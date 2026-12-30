# Offline voice on the v1.0.3-paise.4 release line

Version 1.0.6 adds voice commands to commit `18feb29790d5f0aebd2c07c4bb7dbf8c1ecf2228`. It keeps the installer identity, billing database schema, data path, invoice deletion, and number reuse behavior of that release.

## Speak a command

1. Open **Voice assistant**. Select **Start microphone**, or press **F8**.
2. Speak while **Listening** is visible. The meter shows the input level. Press **F8** again to finish early. The application also stops after a pause or at 20 seconds.
3. Wait for **Processing** to finish. Check the editable transcript, particularly customer and product names, prices, quantities, and GST. Select **Run command**.
4. For an issue, deletion, correction, payment, new customer or product, or print, use **Review and confirm** and check the Windows confirmation. A spoken “yes” cannot approve a transaction.

Turn on **Assistant mode** for live text and hands-free submission. Start the microphone for each turn. The assistant decodes provisional text while you speak, then interprets the complete command after a pause. If it asks you to check the transcript, edit it and select **Run command**. Small is the default for the final transcript. Turn on Base in **Voice settings** to prioritize speed. Replies are spoken locally by default in Assistant mode and can be muted.

If the meter stays flat, check the microphone's mute switch and the input level under **Windows Settings → System → Sound → Input**. Check **Privacy & security → Microphone** and allow desktop apps to use it. Under **Voice settings**, choose your microphone or **Windows default**. Start listening once to populate the available devices. Noise reduction is enabled by default. If the transcript is inaccurate, use **Small multilingual** and try selecting **English** or **தமிழ்** for a command in one language. Use **Automatic** for mixed speech. On a slower computer, select **Base multilingual (faster)**. Typed commands are available when the microphone is disabled.

## Examples

| Say | Result |
| --- | --- |
| “Create an invoice for ABC Industries with 50 steel rods at 250 rupees each and 18 percent GST.” | Builds the invoice using stored customer and product records and previews it using the existing billing calculations. |
| “ABC Industriesக்கு ஒரு புது இன்வாய்ஸ் உருவாக்கு.” | Selects the customer and asks which products to add. |
| “ABC Industries ku 50 steel rods add pannu, rate 250 rupees, GST 18 percent.” | Builds the same invoice from a mixed-language command. |
| “ஐம்பது steel rods add பண்ணு, ஒரு piece இருநூற்றி ஐம்பது ரூபாய்.” | Adds the product and asks for GST if needed. |
| “Quantity 100 ஆக்கு”, “Rate 300 ரூபாய் வை”, or “GST remove பண்ணு.” | Updates the last item's quantity or rate, or switches the invoice to Non-taxable. |
| “Add another item”, “Remove the last item”, or “Undo the last draft modification.” | Prompts for another product or changes the active draft. |
| “Set invoice number 45”, “Set invoice date 2026-12-30”, or “Set purchase order PO-123.” | Edits an invoice field. |
| “இந்த invoice save பண்ணு”, “Issue invoice”, or “Open draft in editor.” | Saves a draft, requests confirmation to issue, or transfers the draft to the ordinary editor. |
| “Invoice number 45 open பண்ணு”, “Print preview காட்டு”, “Print invoice 45”, or “Export PDF invoice 45.” | Opens or outputs a saved invoice. |
| “Correct invoice 45 because the quantity was entered incorrectly.” | Starts a correction. Make the edits, then say “Save correction.” |
| “Delete invoice number 45.” | Shows details for permanent deletion, including any payments that would be deleted. The original number reuse rules apply. |
| “Record payment 5000 rupees”, or “ABC Industries paid 5000 rupees today.” | Asks for an invoice when one cannot be identified. A payment is recorded only after confirmation. |
| “ABC company pending amount எவ்வளவு?”, “Show today's sales”, or “Show last month's GST report.” | Reads the company balance or opens the existing report for the requested period. |

Say a numbered choice or the exact stored name when the assistant asks you to distinguish similar records. Use the customer and product screens to edit existing master data. This release records payments against issued invoices and provides its original CSV reports. Company ledgers, advance payments, and payment reversals are outside this release's database and operations.

## Local audio and storage

Both speech models are multilingual and run on the CPU. The waveform is live while recording. Assistant mode decodes partial phrases with the bundled Base model. The panel replaces this provisional text with the final transcript when capture ends. Names with unfamiliar pronunciations and code-mixed speech may need correction. English and Tamil text responses are available for common steps. Some prompts and financial detail labels are in English.

**Read responses aloud** enables the bundled English and Tamil Piper voices. Speech synthesis runs on the CPU. eSpeak NG and available local Windows voices provide fallbacks. Activating the microphone stops speech playback. Raw audio is streamed to the recognizer without a recording file. Its transient transcript result file is removed when the recognition job ends. Closing the assistant clears its session history and unsaved voice draft.

## Build and validate

On Windows x64, run `npm ci` followed by `npm run package`. The first build downloads pinned, redistributable voice resources. The installer includes whisper.cpp 1.8.3, quantized Small and Base Whisper models, Piper and its English and Tamil voice models, eSpeak NG 1.52.0, third-party notices and source archives, and the Microsoft x64 Visual C++ runtime DLLs. See the [Piper voice notice](build/piper-voices-NOTICE.txt) for attribution. If necessary, point `INVOICE_VC_RUNTIME_DIR` at the licensed x64 redistributable DLL directory on a build host. No downloads or development tools are required on the billing computer.

The Whisper models occupy 249,793,112 bytes together. Small is 190,085,487 bytes and Base is 59,707,625 bytes. The tested 1.0.6 installer is 537.7 MiB. The installed program files occupy 848.4 MiB, including 481.6 MiB for voice resources. Business data and backups are stored separately.

- `npm test` runs existing billing and new voice tests. Set `INVOICE_STUDIO_TEST_VOICE` to the absolute staged voice resource folder to include local English and Tamil synthesized-audio recognition.
- `npm run test:windows` runs the original desktop billing workflow.
- `npm run test:voice:windows` checks audio permission, worklet capture with a quiet synthetic stream, transcription, device error feedback, and issue confirmation.
- From a clean Windows profile, `powershell -File tests/installer-smoke.ps1 -Setup release/M.M-Invoice-Studio-Setup.exe -PreviousSetup <v1.0.3-paise.4 installer>` checks the upgrade with a temporary database.
