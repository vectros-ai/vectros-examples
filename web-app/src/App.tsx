import { extractErrorMessage, useAuth } from '@vectros-ai/react/core';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';

import * as listings from './listings';
import type { Listing } from './listings';
import { auth, myUserId } from './vectros';

function explain(error: unknown): string {
  const message = extractErrorMessage(error) ?? (error instanceof Error ? error.message : 'Something went wrong.');
  // The exchange does not say why it refuses, so in development name what to check.
  if (import.meta.env.DEV && message.startsWith('Token exchange failed: 404')) {
    return `${message}. The sign-in provider is not verified yet, or the audience does not match the blueprint. Run: npm run verify-sign-in`;
  }
  return message;
}

/** Handles the two addresses that lead into the app: the return from sign-in, and an invitation link (/accept?t=...). */
async function arrive(signedIn: boolean, finishSignIn: () => Promise<unknown>) {
  const { pathname, search } = window.location;
  const invited = pathname === '/accept' && new URLSearchParams(search).get('t');
  if (invited) sessionStorage.setItem('invitation', invited); // kept while the person is away signing in
  if (pathname === '/callback') await finishSignIn();
  window.history.replaceState({}, '', '/');
  const invitation = sessionStorage.getItem('invitation');
  if (invitation && (signedIn || pathname === '/callback')) {
    sessionStorage.removeItem('invitation');
    await auth.acceptInvite(invitation).catch((error: unknown) => {
      if (!(error instanceof Error && error.message.startsWith('Token exchange failed: 403'))) throw error;
      throw new Error(
        'The invitation was not accepted. Sign in with the email address it was sent to, confirm that address, then open the link again. ' +
          'If it has expired or was already used, ask for a new one.',
      );
    });
  }
}

export function App() {
  const { user, loading, signInWithRedirect, handleRedirectCallback, signOut } = useAuth();
  const [error, setError] = useState<string>();
  const [ready, setReady] = useState(false);
  const started = useRef(false); // a sign-in code works once, and React runs effects twice in development

  useEffect(() => {
    if (loading || started.current) return;
    started.current = true;
    arrive(!!user, async () => handleRedirectCallback?.())
      .catch((e: unknown) => setError(explain(e)))
      .finally(() => setReady(true));
  }, [loading, user, handleRedirectCallback]);

  if (!ready) return <main>Loading…</main>;
  if (!user) {
    return (
      <main>
        <h1>My app</h1>
        {error && <p role="alert">{error}</p>}
        <button onClick={() => signInWithRedirect?.().catch((e: unknown) => setError(explain(e)))}>Sign in or sign up</button>
      </main>
    );
  }
  // The name goes on every listing, where everyone reads it. The person can change it, and it is never filled with their email address.
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ');
  return (
    <main>
      <header>
        <h1>My app</h1>
        <span>{user.email}</span>
        <button onClick={() => void signOut()}>Sign out</button>
      </header>
      {error && <p role="alert">{error}</p>}
      <Listings myName={name} nameKey={`name:${user.sub}`} />
    </main>
  );
}

function Listings({ myName, nameKey }: { myName: string; nameKey: string }) {
  const [query, setQuery] = useState('');
  const me = useQuery({ queryKey: ['me'], queryFn: myUserId });
  const all = useInfiniteQuery({
    queryKey: ['listings'],
    queryFn: ({ pageParam }) => listings.list(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next,
    enabled: !query,
  });
  const found = useQuery({ queryKey: ['listings', query], queryFn: () => listings.search(query), enabled: !!query });

  const shown = query ? found.data : all.data?.pages.flatMap((page) => page.listings);
  const error = query ? found.error : all.error;

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQuery(String(new FormData(event.currentTarget).get('query')).trim());
  }

  return (
    <>
      <AddListing myName={myName} nameKey={nameKey} />
      <form role="search" onSubmit={submitSearch}>
        <input name="query" type="search" aria-label="Search" placeholder="Search by words or by meaning" />
        <button>Search</button>
      </form>
      {error ? <p role="alert">{explain(error)}</p> : !shown && <p>Loading…</p>}
      {shown?.length === 0 && (query || !all.hasNextPage) && <p>{query ? 'No results.' : 'Nothing here yet.'}</p>}
      <ul>
        {shown?.map((listing) => (
          <Item key={listing.id} listing={listing} mine={!!me.data && listing.ownerId === me.data} />
        ))}
      </ul>
      {!query && all.hasNextPage && (
        <button disabled={all.isFetchingNextPage} onClick={() => void all.fetchNextPage()}>
          Show more
        </button>
      )}
    </>
  );
}

/** `nameKey` differs for each person, so on a shared browser nobody posts under someone else's name. */
function AddListing({ myName, nameKey }: { myName: string; nameKey: string }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(localStorage.getItem(nameKey) ?? myName);
  const add = useMutation({
    mutationFn: listings.add,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['listings'] }),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const ownerName = String(data.get('ownerName'));
    localStorage.setItem(nameKey, ownerName);
    setName(ownerName);
    add.mutate(
      { title: String(data.get('title')), description: String(data.get('description')), ownerName },
      { onSuccess: () => form.reset() },
    );
  }

  return (
    <form onSubmit={submit}>
      <input name="title" required aria-label="Title" placeholder="Title" />
      <input name="description" aria-label="Description" placeholder="Description" />
      <input name="ownerName" required aria-label="Your name" placeholder="Your name, shown to everyone" defaultValue={name} />
      <button disabled={add.isPending}>Add</button>
      {add.error && <p role="alert">{explain(add.error)}</p>}
    </form>
  );
}

function Item({ listing, mine }: { listing: Listing; mine: boolean }) {
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: (work: () => Promise<void>) => work(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['listings'] }),
  });
  const other = listing.status === 'open' ? 'closed' : 'open';

  return (
    <li>
      <h2>{listing.title}</h2>
      <p>{listing.description}</p>
      <p>
        {listing.ownerName}, {listing.status}
      </p>
      {/* Hiding the buttons is for looks. The role in the blueprint is what refuses someone else's change. */}
      {mine && (
        <>
          <button disabled={change.isPending} onClick={() => change.mutate(() => listings.setStatus(listing.id, other))}>
            Mark as {other}
          </button>
          <button disabled={change.isPending} onClick={() => change.mutate(() => listings.remove(listing.id))}>
            Delete
          </button>
        </>
      )}
      {change.error && <p role="alert">{explain(change.error)}</p>}
    </li>
  );
}
