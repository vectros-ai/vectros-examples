/**
 * upload-price.spec.ts — the upload price and the upload refusals.
 *
 * The charge: each upload is charged when its file arrives. A file whose text is read (here, text files) is charged the size
 * price, 100 milli-credits up to 1,000,000 bytes and 20 more for each further million bytes or part of one (so a text file of
 * 1,000,001 bytes costs 120), and is counted in `documents.ingest.fileProcessed`. An image uploaded with
 * `indexMode: NONE` and no `ocr` is stored without being read for a flat 100 milli-credits, counted in `documents.ingest.fileStored`. These are EXACT deltas
 * of the split counters, so this spec runs alone: nothing else may upload to the tenant
 * between its two readings.
 *
 * The refusals: over the extraction ceiling (51,000,000 bytes), an init that declares a document format, or leaves the type
 * unknown, is refused with a 400 that says what to change; the same init declaring a type text is never extracted from is
 * accepted. These need no bytes: the init refuses before any upload.
 *
 * Not here: the 402 when the price does not fit, and the refusal after the file arrives. Both need the tenant's credit limit
 * moved, which a smoke run does not do.
 */
import { client } from '../src/client';
import { pollUntil, tryCleanup, presignedUploadHeaders, expectReject, withSize } from '../src/helpers';

const CEILING_BYTES = 51_000_000;

// A 1x1 transparent PNG: its signature is one the upload event recognizes as an image.
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
);
const TEXT = Buffer.from('upload price smoke probe: a small text file whose text is read.\n', 'utf8');
// One byte over the first million: the size price's second step (100 + 20). Plain ASCII text, so its text is read.
const TEXT_OVER_ONE_MB = Buffer.alloc(1_000_001, 'a');

interface Split { count: number; creditsMilli: number }
interface Uploads { processed: Split; stored: Split }

const zero: Split = { count: 0, creditsMilli: 0 };
const uploads = async (): Promise<Uploads> => {
    const u = (await client.auth.getUsage()) as unknown as {
        documents?: { ingest?: { fileProcessed?: Split; fileStored?: Split } };
    };
    const ingest = u.documents?.ingest ?? {};
    return { processed: ingest.fileProcessed ?? zero, stored: ingest.fileStored ?? zero };
};

const TERMINAL = new Set(['INDEXED', 'SKIPPED', 'STORED', 'FAILED']);

describe('upload price', () => {
    const docIds: string[] = [];

    afterAll(async () => {
        for (const id of docIds) {
            await tryCleanup(`delete doc ${id}`, () => client.documents.deleteDocument({ id }));
        }
    });

    async function uploadAndSettle(fileName: string, fileType: string, body: Buffer): Promise<string> {
        const upload = await client.documents.uploadDocument(withSize({ fileName, fileType, indexMode: 'NONE' }, body));
        docIds.push(upload.id!);
        const put = await fetch(upload.uploadUrl!, {
            method: 'PUT',
            body,
            headers: { 'Content-Type': fileType, ...presignedUploadHeaders(upload) },
        });
        expect(put.status).toBe(200);
        const settled = await pollUntil(`${fileName} settles`, async () => {
            const d = await client.documents.getDocument({ id: upload.id! });
            return TERMINAL.has(d.indexStatus ?? '') ? d : undefined;
        }, 120_000);
        expect(settled.indexStatus).toBe('STORED');
        return upload.id!;
    }

    test('a file whose text is read is charged the size price, by the started million bytes; an image is stored for the flat price', async () => {
        const before = await uploads();

        await uploadAndSettle('upload-price-probe.txt', 'text/plain', TEXT);
        await uploadAndSettle('upload-price-probe-big.txt', 'text/plain', TEXT_OVER_ONE_MB);
        await uploadAndSettle('upload-price-probe.png', 'image/png', PNG);

        // usage counters update about a second after the write that incurred them
        const after = await pollUntil('all three uploads counted', async () => {
            const u = await uploads();
            return u.processed.count >= before.processed.count + 2 && u.stored.count > before.stored.count ? u : undefined;
        }, 60_000, 2_000);

        expect(after.processed.count - before.processed.count).toBe(2);
        expect(after.processed.creditsMilli - before.processed.creditsMilli).toBe(100 + 120);
        expect(after.stored.count - before.stored.count).toBe(1);
        expect(after.stored.creditsMilli - before.stored.creditsMilli).toBe(100);
    });

    test('over the extraction ceiling, a document format or an unknown type is refused, and a declared media type is accepted', async () => {
        const over = CEILING_BYTES + 1;

        const pdf = await expectReject(client.documents.uploadDocument(
            { fileName: 'big.pdf', fileType: 'application/pdf', indexMode: 'NONE', size: over }), 400);
        expect(JSON.stringify(pdf.body)).toContain(`a file of type application/pdf can be at most ${CEILING_BYTES} bytes`);

        // no fileType, and an extension the init does not infer: the type is unknown, and the 400 says to declare it
        const undeclared = await expectReject(client.documents.uploadDocument(
            { fileName: 'film.mkv', indexMode: 'NONE', size: over } as never), 400);
        expect(JSON.stringify(undeclared.body)).toContain("set 'fileType' to its media type");

        const declared = await client.documents.uploadDocument(
            { fileName: 'film.mkv', fileType: 'video/x-matroska', indexMode: 'NONE', size: over });
        docIds.push(declared.id!);
        expect(declared.uploadUrl).toMatch(/^https:\/\//);
    });
});
