# Local OCR assets

- [tesseract.js-core 7.0.0](https://www.npmjs.com/package/tesseract.js-core/v/7.0.0), Apache 2.0 (LICENSE). The non-SIMD LSTM core uses separate WASM. The original glue file SHA-256 was 6510efc4e8b45c5465df30679b9911ffe0071cd2ee982fa064e6f5136ef2de85. PIBASE appended a comment and an ES module default export. No changes to the binary.
- [Tesseract English tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast), Apache 2.0 (LICENSE and english-license.txt). Pinned by digest from the installed English language package.
- Additional image processing license notices for Leptonica, PNG and zlib are included alongside this file. No CDN loader or runtime package manager.

SHA-256 pins

```
7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2  eng.traineddata
bf01675b5062fe6b613c5985d5c9500411d1e0ad519024156030495a9aaab0c8  tesseract-core-lstm.js
66b17df6e20c5329a17ffa9c202a47eaa3e32500b253d4c7f38e7f2bc01457c3  tesseract-core-lstm.wasm
```
