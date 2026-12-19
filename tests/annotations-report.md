# Pro screenshot annotation checks

The browser checks use a synthetic chart and synthetic pointer events. They ran in Chrome against the bundled editor. The screenshots show the example viewer.

![Annotated viewer](artifacts/annotation-view.jpg)

![Editor toolbar](artifacts/annotation-editor.jpg)

## Acceptance results

| Test | Result |
| --- | --- |
| 1. Zoom, pan, fit | Passed locally with simulated wheel, drag, two-pointer pinch and double tap. |
| 2. Draw and edit | Passed locally for rectangle, arrow, pen, text, move, resize, color, delete, undo and redo. |
| 3. Draw while zoomed | Passed locally. The rectangle kept its normalized position after Fit. |
| 4. Reopen offline | Passed in the editor harness using local storage. Android restart remains untested. |
| 5. Other screen size | Passed with a resized browser viewport. Phone-to-PC sync remains untested. |
| 6. Offline conflict | Unit test passed for newest complete slot annotations, including clearing. Reconnection on two devices remains untested. |
| 7. Preview and export | Passed locally for the annotated IndexedDB preview and original-resolution flattened image. Android share sheet remains untested. |
| 8. Cloud size and files | The Firestore SDK accepted the serialized note without a network write. A sample with four marks and 80 pen points was 2,078 JSON bytes. The editor creates no Drive or Storage files. Production document size and file counts were not checked. |
| 9. Replace and remove | The app prompts before keeping drawings on replacement and removes annotations with the image. The native picker flow remains untested. |

## Browser log

~~~text
PASS Mouse wheel zoom reaches 4x
PASS Mouse drag pans while zoomed
PASS Double tap resets to fit
PASS Two-pointer pinch reaches 4x
PASS Zoomed rectangle stays at the same image coordinate after Fit
PASS Rectangle, arrow, pen and text render
PASS Selected rectangle moves
PASS Rectangle handle resizes
PASS Selected item recolors
PASS Delete removes selection
PASS Undo restores selection
PASS Redo removes it again
PASS Annotations reopen from local storage
PASS Different viewport preserves image coordinates
PASS Export retains original image resolution
PASS Annotated preview is cached locally
PASS Original image remains unchanged
All local browser checks completed.
~~~

Five Node tests passed. The Android debug build completed successfully. Run the unit checks with `pnpm test:annotations`. Build the browser harness with `pnpm test:annotations:build`, then open `tests/annotations.browser.html` in Chrome.

## Build and hosting

PnL Pro 1.0.4 preview was built as an Android debug APK. Firebase Hosting deployment completed. The hosted HTML, stylesheet and JavaScript bundle matched the local build by SHA-256. Firestore rules were not deployed.
