# xterm.js (vendored)

Terminal emulator for the Consola tab. Static files copied byte for byte from the npm tarballs;
nothing is built, patched or executed. No `package.json` dependency.

| Package | Version | File here | Source in tarball | sha256 |
|---|---|---|---|---|
| `@xterm/xterm` | 6.0.0 | `xterm.js` | `package/lib/xterm.js` | `14903579ff54664cd72f8e8699e6961a6272c21863ec1c3b118cdc8af5d4a972` |
| | | `xterm.css` | `package/css/xterm.css` | `854a7c0fb70e8b1a083c16797ab827299fb18744f5ad34f227b48337e33293c6` |
| | | `LICENSE-xterm` | `package/LICENSE` (MIT) | copy |
| `@xterm/addon-fit` | 0.11.0 | `addon-fit.js` | `package/lib/addon-fit.js` | `ba3ea256ce0620a0992a197d6c9baea64823fc93d8da07a9e366ca9943c18527` |
| | | `LICENSE-addon-fit` | `package/LICENSE` (MIT) | copy |

Registry: https://registry.npmjs.org/ (`dist.integrity`, checked against the downloaded tarballs):

- `@xterm/xterm@6.0.0`: `sha512-TQwDdQGtwwDt+2cgKDLn0IRaSxYu1tSUjgKarSDkUM0ZNiSRXFpjxEsvc/Zgc5kq5omJ+V0a8/kIM2WD3sMOYg==`
- `@xterm/addon-fit@0.11.0`: `sha512-jYcgT6xtVYhnhgxh3QgYDnnNMYTcf8ElbxxFzX0IZo+vabQqSPAjC3c1wJrKB5E19VwQei89QCiZZP86DCPF7g==`

Vendored on 2026-12-15. The `.js` files keep their `//# sourceMappingURL` line (changing it would break
the hash); the `.map` files are not included, so DevTools shows a harmless 404.

## How to update

1. In an empty directory outside the repo: `npm pack @xterm/xterm@<version> @xterm/addon-fit@<version>`.
2. Compare each tarball: `openssl dgst -sha512 -binary <tgz> | base64` must equal `npm view <pkg>@<version> dist.integrity`.
3. `tar -xzf` and copy the files of the table above unchanged; run `sha256sum` and update this file.
4. Do not run anything from the package. Check the dashboard CSP still holds (no `unsafe-eval`).
