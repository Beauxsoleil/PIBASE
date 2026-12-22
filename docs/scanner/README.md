# Boudreaux Lead Card Scanner

On the phone, use **Boudreaux → Actions → Scan Lead Card** or **New applicant → Scan Lead Card**. Take a photo or choose an image. Use one card, straighten it, and crop to just the five supported lines before choosing **Read printed card**. Check the amber suggestions against the image and correct the fields. Enter missing values manually or paste selected text using Live Text if available. Confirm **Review & create**. After the authorized write succeeds, Tracker offers **Scan Another Card**.

![Synthetic local review in Chromium](review.png)

[Phone-width simulation](phone.png)

## What the scanner accepts

Use a printed English label, colon and value on each line. Accepted labels include Name or Full Name, Phone or Cell, Email, Age, and City or General Area. The parser leaves conflicting labels, unclear formats, unknown areas and missing values blank. Only Tracker's existing areas are selectable. Phone validation uses North American ten-digit formatting with optional country code 1. Age validation checks format and range, never eligibility. Name is required. All OCR suggestions need review regardless of confidence. This feature does not infer priority, qualification, or missing values.

The OCR engine processes the entire **cropped** image in temporary worker memory. It can encounter unrelated text in that region. There is no extraction target or output field for SSNs, legal history, medical details or notes. Only allowlisted suggestions cross the worker boundary. Pattern checks cannot identify every sensitive string disguised as a valid field. Crop out unrelated details and verify the five values. The local OCR transcript never goes into a form, log, analytics event, storage or provider request. The scanner releases object URLs, canvases, worker and inputs on exit, retake, logout or successful save. A photo already in the device library remains under user control.

## Optional Read with AI

The owner can enable **Lead card vision** in AI Integration after free-form profile approval and a passing live connection test for the current revision. This capability starts off. It does not require enabling General Chat. A successful text test does not establish model image support. Verify the authorized image scope and retention terms before using real cards.

After adjusting the crop, choose **Read with AI** while online. Review the exact JPEG and choose **Confirm send once** or cancel. Everything visible in the crop goes to GenAI.mil, even if it is outside the five requested fields. Never include other people, SSNs, medical or legal details in the crop. Dismissing a request already in flight discards its result and cannot recall it. Each retry requires another preview and confirmation.

For AI reads the browser removes metadata and previews a JPEG under 250,000 bytes with a long edge of at most 1,024 pixels. It reduces JPEG quality first, then resolution if needed. Check that fine handwriting is still legible before confirming. Local OCR keeps its original resolution. Vision requests allow 60 seconds for the provider. Vision uses the profile output budget with a minimum of 1,000 tokens and a maximum of 2,000. Text requests keep the profile budget unchanged.

The gateway retains its 1,600-pixel and 1,500,000-byte input limits. The gateway checks a single 8-bit baseline or progressive frame, scan headers, restart markers, dimensions and envelope before provider use. It strips standard JFIF and ICC segments, rejects APP1 (including EXIF), comments and unsupported markers, and rejects bytes after the first end marker. Validation is structural and does not decode pixels. An image_invalid failure shows an allowlisted reason in the current session only. It constructs the instructions and image part without local OCR, form contents, applicant records, history or caller-controlled configuration. It reads the first JSON object, including inside prose or code fences. It maps supported aliases, converts integer ages to strings and nulls to blanks, and returns only the five scanner fields. Invalid contact formats and unknown areas become blanks. Duplicate or missing required keys, malformed objects, truncation and length violations still fail. PIBASE retains only the outcome, timestamp, capability and usage counters. The image and provider response are not retained. Separately confirming record creation saves the reviewed applicant fields through the ordinary Tracker workflow.

Check **Verify AI** suggestions against the original. The scanner preserves manual edits. Unsupported areas or invalid values require manual entry. Use printed OCR or Live Text if the service rejects the image, times out or returns an invalid result. Model support and accuracy remain unverified until a synthetic live test.

## Access, duplicates and offline use

The UI relies on the existing signed-in owner status and loaded applicants. The scanner uses the existing applicant create and mirror path. A fresh Firestore unfiltered count with limit 1 checks the owner-only list permission on recruiter mappings without fetching mapping contents. Rules are unchanged. This is an application feature gate. Other existing writer roles retain their original permissions to create ordinary applicant documents.

SURVEY imports use upstream duplicate candidates. No reusable local matching function exists for arbitrary cards. The scanner compares normalized names, email and phone across loaded folders and rechecks against a fresh server read of the applicants collection on confirmation. This costs one collection read per attempt and is not an atomic uniqueness guarantee across devices. A single match blocks creation, including potential namesakes. Resolve in Tracker. Failed writes show no success. If connectivity drops after submission, wait for Firestore acknowledgment and check Tracker before retrying.

Open once while online in an authorized session and wait for reader readiness. The service worker caches static reader assets on demand (about 6.8 MiB). A warm session can scan offline. Cold offline authentication, browser cache eviction and offline writes are unsupported. Images are limited to 20 MB and downscaled to 2,000 pixels on the longest edge. HEIC support depends on the decoder. Use JPEG for compatibility. Manual entry works when the worker or WebAssembly is unavailable.

[Dependency licenses, changes and SHA-256 pins](../../scanner/ocr-v1/NOTICE.md)

## Synthetic verification

Run from the repository root with Node 22+ and Python Playwright with Chromium installed. Set CHROMIUM to a local executable if necessary.

```sh
node --test tests/scanner.test.mjs
python3 tests/scanner-browser.py
```

The browser harness serves only synthetic fixtures over loopback, without Firebase credentials, real records, external SDKs or live writes. It exercises the actual scanner, worker, bundled engine, model and service-worker cache routes with a simulated authorization and save adapter. SCREENSHOT=1 regenerates the two images. The separate Firestore emulator suite checks the owner query against real rules.

- Chromium 131 at 390 × 844 and 940 × 900. The clean printed sample, corrected rotation offline and dim image with contrast correction returned all five expected values. Incomplete and malicious fixtures produced only the expected supported values.
- A printed age label with two synthetic freehand digits returned 21. This single example gives no reliability estimate for real handwriting, names, or cursive.
- Tested crop/reset, retake, duplicate blocking, confirmation dismissal, logout, pending double taps, failed write simulation, unavailable worker and local-only requests. No physical iPhone, Safari, installed iOS PWA, real camera, HEIC or production save was tested. Verify those with synthetic cards before rollout.
