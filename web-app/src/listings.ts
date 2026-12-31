/** Every call the app makes. The field names match blueprint/my-app.blueprint.yaml: change them together. */
import { myUserId, vectros } from './vectros';

/** Set this to true if the blueprint lets people read only their own listings. A wider request is then refused. */
const ONLY_MINE = false;

async function whose(): Promise<{ userId?: string }> {
  return ONLY_MINE ? { userId: (await myUserId()) ?? undefined } : {};
}

export interface Listing {
  id: string;
  /** Who created it. Vectros sets this from the token, so it cannot be faked. */
  ownerId?: string;
  title: string;
  description: string;
  /** What the owner's app sent as their name: a label, not proof. */
  ownerName: string;
  status: 'open' | 'closed';
}

interface Row {
  id?: string;
  userId?: string;
  payload?: Record<string, unknown>;
}

function toListing(row: Row): Listing {
  const text = (field: string) => String(row.payload?.[field] ?? '');
  return {
    id: row.id ?? '',
    ownerId: row.userId,
    title: text('title'),
    description: text('description'),
    ownerName: text('ownerName'),
    status: row.payload?.status === 'closed' ? 'closed' : 'open',
  };
}

export interface Page {
  listings: Listing[];
  /** Pass it back to read the next page. Absent on the last one. */
  next?: string;
}

/** One page, newest first (oldest first with ONLY_MINE). Without `includePayload`, a listing over 4 KB would come back without its text. */
export async function list(startFrom?: string): Promise<Page> {
  const page = await vectros.records.listRecords({ type: 'listing', limit: 50, includePayload: true, ...(await whose()), ...(startFrom ? { startFrom } : {}) });
  return { listings: (page.data ?? []).map(toListing), next: page.nextCursor ?? undefined };
}

/** By words and by meaning, best match first. A new listing takes a few seconds to appear here. */
export async function search(query: string): Promise<Listing[]> {
  const found = await vectros.search.content({ query, mode: 'HYBRID', typeName: 'listing', limit: 20, ...(await whose()) });
  const ids = [...new Set((found.results ?? []).flatMap((hit) => (hit.documentId ? [hit.documentId] : [])))];
  if (ids.length === 0) return [];
  // A search result points at a record, so read the records, and keep the order of the results.
  const rows = await vectros.records.batchGetRecords({ ids });
  const byId = new Map((rows.data ?? []).map((row: Row) => [row.id, toListing(row)]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

export async function add(listing: Pick<Listing, 'title' | 'description' | 'ownerName'>): Promise<void> {
  await vectros.records.createRecord({ body: { typeName: 'listing', payload: { ...listing, status: 'open' } } });
}

/** Refused for anyone but the owner, by Vectros and not by this app. The same goes for `remove`. */
export async function setStatus(id: string, status: Listing['status']): Promise<void> {
  await vectros.records.patchRecord({ id, body: { payload: { status } } });
}

export async function remove(id: string): Promise<void> {
  await vectros.records.deleteRecord({ id });
}
