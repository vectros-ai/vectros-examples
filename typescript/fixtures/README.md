# Smoke test fixtures

This directory holds binary fixtures used by smoke tests. Keep files small
(< 100 KB each).

## Expected files

- `sample.pdf` — ~29 KB synthetic clinical-note PDF used by
  `documents-upload.spec.ts` and `documents-storetext.spec.ts`. Must contain:
  - At least one exact phrase matching `SAMPLE_PDF_KNOWN_PHRASE` in
    `src/fixtures.ts` (currently `"systolic blood pressure"`).
  - Content semantically related to medical/clinical topics (so SEMANTIC-mode
    queries via `SAMPLE_PDF_SEMANTIC_PHRASE` retrieve it via vector
    similarity).
  - At least 500 words of body text so the indexer produces multiple chunks
    (exercises chunk-level scoring).

- `scanned.pdf` — ~5 KB, one page that is only an image of printed text, used by `documents-ocr.spec.ts`. The word
  `SCANNED_PAGE_WORD` in `src/fixtures.ts` is in the image and nowhere else.
- `mixed.pdf` — ~5 KB, used by the same spec. Page one has text (it holds `MIXED_PDF_TEXT_WORD`); page two is the same
  scanned page.

The PDFs are committed files rather than generated at test time: test environments
may not have PDF tooling, and generation introduces nondeterminism. To replace one,
generate a new file with any PDF writer — LibreOffice, pandoc, or a Python script.

## Why these aren't generated dynamically

The full document-indexing flow (text extraction + embedding + index ingest)
is the most expensive smoke test path. Variation in the input PDF would
change chunk boundaries and similarity scores, making assertions fragile.
A committed binary keeps the search assertions stable across runs.
