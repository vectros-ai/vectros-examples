/**
 * documents-ocr.spec.ts — text read from scanned pages and images (`ocr`, which defaults to `on` for a searchable document).
 *
 * A scanned PDF, the scanned pages of a PDF that has text on other pages, and a JPEG, PNG or TIFF image are read with OCR
 * after the upload, and `textSource` says where a document's text came from. Each page read is charged, so the files here
 * are one page of scan each. Reading takes from seconds to minutes, so every case polls.
 */
import * as fs from 'fs';
import { client } from '../src/client';
import { expectReject, pollUntil, pollUntilSearchable, presignedUploadHeaders, tryCleanup, uniqueTag, withSize } from '../src/helpers';
import { MIXED_PDF_PATH, MIXED_PDF_TEXT_WORD, SAMPLE_PDF_PATH, SCANNED_PAGE_WORD, SCANNED_PDF_PATH } from '../src/fixtures';

const TERMINAL = new Set(['INDEXED', 'SKIPPED', 'STORED', 'FAILED']);
const OCR_BUDGET_MS = 300_000;

/** The fields under test, read structurally so this spec compiles against an SDK published before them. */
interface OcrFields {
    id?: string;
    indexStatus?: string;
    ocr?: string;
    textSource?: string;
    ocrConfidence?: number;
    ocrLowConfidenceWordRatio?: number;
    extraction?: { outcome?: string };
}

describe('documents (scanned pages and images)', () => {
    let userId: string;
    let testStartedAt: string;
    const docIds: string[] = [];

    beforeAll(async () => {
        testStartedAt = new Date().toISOString();
        const user = await client.identity.createUser({ body: { externalId: uniqueTag() } });
        userId = user.id!;
    });

    afterAll(async () => {
        for (const id of docIds) {
            await tryCleanup(`delete doc ${id}`, () => client.documents.deleteDocument({ id }));
        }
        await tryCleanup('delete user', () => client.identity.deleteUser({ id: userId }));
    });

    async function uploadAndFinish(fileName: string, fileType: string, body: Buffer, more: object = {}): Promise<OcrFields> {
        const upload = await client.documents.uploadDocument(withSize({ fileName, fileType, indexMode: 'HYBRID', userId, ...more }, body));
        docIds.push(upload.id!);
        const put = await fetch(upload.uploadUrl!, {
            method: 'PUT',
            body,
            headers: { 'Content-Type': fileType, ...presignedUploadHeaders(upload) },
        });
        expect(put.status).toBe(200);
        return pollUntil(`${fileName} finishes`, async () => {
            const doc = (await client.documents.getDocument({ id: upload.id! })) as OcrFields;
            return TERMINAL.has(doc.indexStatus ?? '') ? doc : undefined;
        }, OCR_BUDGET_MS);
    }

    async function textOf(id: string): Promise<string> {
        const read = (await client.documents.getDocumentText({ id })) as unknown as { text?: string };
        return read.text ?? '';
    }

    test('a scanned PDF is read by default, and a word that is only in the image finds it', async () => {
        const doc = await uploadAndFinish('smoke-scanned.pdf', 'application/pdf', fs.readFileSync(SCANNED_PDF_PATH));
        expect(doc.indexStatus).toBe('INDEXED');
        expect(doc.ocr).toBe('on');
        expect(doc.textSource).toBe('OCR');
        expect(doc.ocrConfidence).toBeGreaterThan(0);
        expect(doc.ocrConfidence).toBeLessThanOrEqual(1);
        expect(doc.ocrLowConfidenceWordRatio).toBeGreaterThanOrEqual(0);
        expect(await textOf(doc.id!)).toContain(SCANNED_PAGE_WORD);
        await pollUntilSearchable(SCANNED_PAGE_WORD, doc.id!, 60_000, 'TEXT', testStartedAt);
    }, OCR_BUDGET_MS + 90_000);

    test('a PDF with text on one page and a scan on another keeps both, in page order', async () => {
        const doc = await uploadAndFinish('smoke-mixed.pdf', 'application/pdf', fs.readFileSync(MIXED_PDF_PATH));
        expect(doc.indexStatus).toBe('INDEXED');
        expect(doc.textSource).toBe('MIXED');
        const text = await textOf(doc.id!);
        expect(text).toContain(MIXED_PDF_TEXT_WORD);
        expect(text).toContain(SCANNED_PAGE_WORD);
        expect(text.indexOf(MIXED_PDF_TEXT_WORD)).toBeLessThan(text.indexOf(SCANNED_PAGE_WORD));
    }, OCR_BUDGET_MS + 30_000);

    test('pages with their own text are not read with OCR', async () => {
        const doc = await uploadAndFinish('smoke-own-text.pdf', 'application/pdf', fs.readFileSync(SAMPLE_PDF_PATH));
        expect(doc.indexStatus).toBe('INDEXED');
        expect(doc.ocr).toBe('on');
        expect(doc.textSource).toBe('EXTRACTED');
        expect(doc.ocrConfidence).toBeUndefined();
    }, OCR_BUDGET_MS + 30_000);

    test('with `ocr: off` a scanned PDF is stored and says that it has no text', async () => {
        const doc = await uploadAndFinish('smoke-ocr-off.pdf', 'application/pdf', fs.readFileSync(SCANNED_PDF_PATH), { ocr: 'off' });
        expect(doc.indexStatus).toBe('SKIPPED');
        expect(doc.ocr).toBe('off');
        expect(doc.extraction?.outcome).toBe('NO_TEXT');
        expect(doc.textSource).toBeUndefined();
        await expectReject(client.documents.getDocumentText({ id: doc.id! }), 404);
    }, OCR_BUDGET_MS + 30_000);
});
