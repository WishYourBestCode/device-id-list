# Device ID List

A standalone HTML tool for collecting MAC addresses and serial numbers into a list you can copy and paste. This project is separate from the English study website.

## Use the page

1. Open `index.html` in a modern browser, or open this repository's published GitHub Pages site.
2. Paste device information, choose a photo of a device label, or enter IDs manually.
3. Choose whether to read both types of ID, MAC addresses only, or serial numbers only.
4. Review and correct the extracted values before using the list. You can edit records and remove duplicates.
5. Copy or download a combined list, a MAC-only list, or a serial-only list. Tab-separated output is convenient for Excel; CSV and plain text are also available.

For photos, use a sharp, well-lit image with the entire label visible. OCR can confuse `O` with `0`, `I` with `1`, and similar characters. Always compare the result with the label. Photo reading needs an internet connection to download OCR software and its language model on first use.

## Take and record photos on an iPhone

Open [Device ID List](https://wishyourbestcode.github.io/device-id-list/) in Safari on your iPhone. The Photo tab opens first on phone-sized screens.

1. Tap **Take a photo** to open the native camera and photograph one device label.
2. Accept the photo. The page reads it automatically and shows editable device, serial, and MAC fields.
3. Check the IDs against the photo and tap **Save device**. With **Keep my list on this phone** selected, the list is saved in this browser.
4. Tap **Take next photo** to record another device, or choose **View my list** to copy or download the results.

The list contains the extracted IDs; the original photos are used for reading and are not retained with saved records. Lists do not sync between phones or computers. Copy or download your list to move it to another device. Browser storage can be cleared by the user or the browser, so download important lists.

JPG, PNG, and WebP photos are accepted. HEIC/HEIF photos are also accepted when the browser can decode them; Safari 17 added native HEIC support. Unsupported variants receive a message asking for a JPG/PNG copy or screenshot. Native camera behavior depends on the browser; open the link directly in Safari if an in-app browser does not offer the camera. The rear-camera capture preference is requested through the standard HTML `capture` attribute.

Single images chosen from your photo library use the same review-and-save form after **Read selected photos**. Multiple-image imports continue to produce editable text for batch extraction.

## Pasting text

Use labels to make each value unambiguous. Separate devices with a blank line:

```text
Device: Laptop 01
Serial Number: DEMO-00123
MAC Address: 02:11:22:33:44:55

Device: Printer 01
Serial Number: DEMO-00456
MAC Address: 02-AA-BB-CC-DD-EE
```

The example values are fictional. Supported MAC formats include colon-separated, hyphen-separated, dotted, and twelve hexadecimal characters. Labels such as `Serial Number`, `SerialNumber`, `S/N`, `SN`, and `Service Tag` identify serial numbers. Use serial-only mode for a plain list of serial numbers without labels.

CSV or tab-separated text with column headers, and JSON containing `Device`, `Serial`, and `MAC` fields, can also be pasted. One device can have more than one MAC address. A combined export repeats the device and serial number for each MAC address.

Separate unlabeled serial and MAC lists do not establish which values belong together. Add labels, use one record per table row, or edit the records to identify their relationship.

## Collect IDs from Windows

A normal webpage cannot automatically read the computer's BIOS serial number or network adapter MAC addresses. Use the included read-only PowerShell script, then paste its JSON output into the page.

Open and review `collect-device-ids.ps1`, save it on the Windows computer you are documenting, and run it from PowerShell in that folder:

```powershell
.\collect-device-ids.ps1
```

To also copy the output to the clipboard:

```powershell
.\collect-device-ids.ps1 -CopyToClipboard
```

The script requires Windows PowerShell 5.1 or a compatible PowerShell environment with the Windows `NetAdapter` module. It reads the computer name, `Win32_BIOS.SerialNumber`, and the MAC addresses returned by `Get-NetAdapter -Physical`. It does not filter out disconnected adapters. It does not change system settings or execution policy. If your organization's script policy blocks it, use your approved process.

The script reports the serial value supplied by the BIOS and the MAC values reported by Windows. Missing or placeholder firmware values still need review; a reported adapter MAC may differ from its printed factory address when MAC randomization or an override is in use.

For a quick manual check:

```powershell
(Get-CimInstance Win32_BIOS).SerialNumber
Get-NetAdapter -Physical | Select-Object Name, MacAddress, Status
```

## Excel and other spreadsheets

Format destination columns as **Text** before pasting to preserve leading zeros and long numeric serial numbers. When opening a CSV, use the spreadsheet's import controls and choose Text for identifier columns. Formula-like exported values receive a leading apostrophe so spreadsheet applications treat them as text; the apostrophe may be visible in other applications.

## Data handling

Device text and photos are processed in the browser. The application does not upload them to a server or commit them to GitHub. Photo recognition downloads Tesseract.js and OCR resources from public content delivery services. The website host and those services receive normal requests for website and software files.

Copy and download controls export only when you use them. Lists are held in memory by default. If you enable **Remember this list on this browser**, the list is saved in this browser's local storage until you disable that option or clear it. Photos are never saved by that option. Clear the list and input when finished, and follow your organization's rules for handling device inventory data.

## Development

The published `index.html` is generated from the project's source files. It can be opened directly without installing dependencies; photo OCR loads its additional resources when needed.

After editing the source, regenerate the page and run the parser tests:

```bash
node build.cjs
node --test parser.test.js
```

GitHub Pages can serve `index.html` from the root of the repository's main branch. The project does not need a server-side application or API key.

## References

- [Microsoft: Get-NetAdapter](https://learn.microsoft.com/en-us/powershell/module/netadapter/get-netadapter)
- [Microsoft: Win32_BIOS and SerialNumber](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-bios)
- [Tesseract.js project and browser OCR documentation](https://github.com/naptha/tesseract.js)
- [WebKit: Safari 17 HEIC support](https://webkit.org/blog/14445/)
- [MDN: HTML camera capture](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/capture)
