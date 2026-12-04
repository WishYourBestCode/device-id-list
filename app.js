(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const parser = window.DeviceParser;
  const STORAGE_KEY = 'device-id-list-v1';
  const MAX_RECORDS = 2000;
  let records = [];
  let history = [];
  let photos = [];
  let scanning = false;
  let scanCancelled = false;
  let toastTimer;
  let selectedTab = 'text';
  let captureDraft = null;
  let localSaveSucceeded = false;
  const commandText = {
    both: '[pscustomobject]@{Device=$env:COMPUTERNAME;Serial=(Get-CimInstance Win32_BIOS).SerialNumber;MAC=@(Get-NetAdapter -Physical | Where-Object MacAddress | Select-Object -ExpandProperty MacAddress)} | ConvertTo-Json',
    serial: '"Serial: $((Get-CimInstance Win32_BIOS).SerialNumber)"',
    mac: 'Get-NetAdapter -Physical | Where-Object MacAddress | Select-Object -ExpandProperty MacAddress'
  };
  const sampleText = 'Device: Laptop 01\nSerial: DEMO-001\nMAC: 02:1A:2B:3C:4D:5E\nMAC: 02:1A:2B:3C:4D:5F\n\nDevice: Printer 02\nS/N: DEMO-002\nMAC: 02-2B-3C-4D-5E-6F\n\nDevice: Tablet 03\nSerial: DEMO-003';

  function toast(message) {
    $('toast').textContent = message;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
  }

  function message(lines, kind = '') {
    const box = $('input-message');
    box.replaceChildren();
    box.className = 'notice ' + kind;
    (Array.isArray(lines) ? lines : [lines]).filter(Boolean).forEach(text => {
      const p = document.createElement('p');
      p.textContent = text;
      box.append(p);
    });
    box.hidden = !box.childElementCount;
  }

  function setTab(tab, focus = false) {
    selectedTab = tab;
    document.querySelectorAll('[data-tab]').forEach(button => {
      const active = button.dataset.tab === tab;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      $('pane-' + button.dataset.tab).hidden = !active;
      if (active && focus) button.focus();
    });
    $('read-mode').hidden = tab === 'manual';
  }

  function mode() { return document.querySelector('input[name="read-mode"]:checked').value; }
  function snapshot() {
    history.push(JSON.stringify(records));
    if (history.length > 20) history.shift();
    $('undo-btn').disabled = false;
  }
  function plainRecord(record) {
    return {device: String(record.device || ''), serial: String(record.serial || ''), macs: [...(record.macs || [])]};
  }
  function persisted() {
    localSaveSucceeded = false;
    if (!$('remember-list').checked) return false;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({version:1,records: records.map(record => ({...plainRecord(record),rawMac:record.rawMac || '',invalidMac:!!record.invalidMac}))}));
      $('save-status').textContent = 'Saved on this browser';
      localSaveSucceeded = true;
      return true;
    } catch (_) {
      $('save-status').textContent = 'Could not save · download your list';
      return false;
    }
  }
  function restore() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!saved || saved.version !== 1 || !Array.isArray(saved.records)) return;
      records = saved.records.slice(0, MAX_RECORDS).map(record => {
        const raw = String(record.rawMac || (Array.isArray(record.macs) ? record.macs.join('\n') : ''));
        const checked = validateMacs(raw);
        return {device:String(record.device || '').slice(0,200),serial:String(record.serial || '').slice(0,200),macs:checked.macs,rawMac:raw,invalidMac:!checked.valid};
      }).filter(record => record.serial || record.macs.length || record.invalidMac);
      $('remember-list').checked = true;
      $('save-status').textContent = 'Restored from this browser';
    } catch (_) { /* Storage may be disabled. The core tool still works. */ }
  }

  function validateMacs(text) {
    if (!text.trim()) return {valid:true,macs:[]};
    const tokens = text.trim().split(/[\n,;\s]+/).filter(Boolean);
    const macs = tokens.map(value => parser.normalizeMac(value));
    return {valid:macs.every(Boolean),macs:[...new Set(macs.filter(Boolean))]};
  }

  function addRecords(incoming, skipDuplicates = true) {
    if (!incoming.length) return {added:0,duplicates:0};
    if (records.length + incoming.length > MAX_RECORDS) {
      message('This list supports up to 2,000 devices. Copy or download the current list, then start a new one.', 'warning');
      return {added:0,duplicates:0,limited:true};
    }
    snapshot();
    let duplicates = 0;
    const existingKeys = new Set(records.filter(record => !record.invalidMac).map(recordKey));
    for (const source of incoming) {
      const record = plainRecord(source);
      const key = recordKey(record);
      if (skipDuplicates && existingKeys.has(key)) { duplicates++; continue; }
      records.push({...record,rawMac:record.macs.join('\n'),invalidMac:false});
      existingKeys.add(key);
    }
    render();
    return {added:incoming.length - duplicates,duplicates};
  }
  function recordKey(record) { return JSON.stringify([record.device.trim(),record.serial.trim(),[...new Set(record.macs)].sort()]); }

  function extract() {
    const text = $('source-text').value;
    if (!text.trim()) { message('Paste device information or read a photo first.', 'warning'); $('source-text').focus(); return; }
    if (text.length > 500000) { message('This text is too large. Please split it into smaller batches.', 'warning'); return; }
    try {
      const result = parser.parseInput(text, {mode:mode()});
      if (!result.records.length) {
        message(['No usable IDs found. For serial numbers, add a label such as “Serial: ABC123”, or choose Serial only for one value per line.',...result.warnings.slice(0,4)], 'warning');
        return;
      }
      const added = addRecords(result.records, $('skip-duplicates').checked);
      if (added.limited) return;
      const lines = [`${added.added} device${added.added === 1 ? '' : 's'} added. ${added.duplicates ? added.duplicates + ' exact duplicate(s) skipped. ' : ''}Review the list before copying.`];
      if (result.ignoredLines) lines.push(`${result.ignoredLines} unrecognized line(s) were not added. Check the source if you expected more IDs.`);
      lines.push(...result.warnings.slice(0,5));
      message(lines, result.warnings.length || result.ignoredLines ? 'warning' : '');
      toast(added.added ? `${added.added} device${added.added === 1 ? '' : 's'} added to your list` : 'No new devices · duplicates skipped');
    } catch (error) { message('Could not read this input. Check the text or enter the IDs manually. ' + error.message, 'error'); }
  }

  function render() {
    $('device-count').textContent = records.length;
    $('serial-count').textContent = new Set(records.map(record => record.serial).filter(Boolean)).size;
    $('mac-count').textContent = new Set(records.flatMap(record => record.macs)).size;
    $('empty-state').hidden = !!records.length;
    $('table-wrap').hidden = !records.length;
    $('dedupe-btn').disabled = !records.length;
    $('clear-list').disabled = !records.length;
    $('undo-btn').disabled = !history.length;
    const body = $('device-rows');
    body.replaceChildren();
    records.forEach((record,index) => {
      const tr = document.createElement('tr');
      for (const field of ['device','serial','mac']) {
        const td = document.createElement('td');
        td.dataset.label = field === 'device' ? 'Device' : field === 'serial' ? 'Serial number' : 'MAC address';
        const input = document.createElement(field === 'mac' ? 'textarea' : 'input');
        if (field === 'mac') input.rows = Math.max(1,Math.min(4,(record.rawMac || '').split('\n').length));
        else { input.type = 'text'; input.maxLength = 200; }
        input.value = field === 'mac' ? record.rawMac : record[field];
        input.placeholder = field === 'device' ? 'Optional name' : field === 'serial' ? 'No serial' : 'No MAC';
        input.spellcheck = false;
        input.autocomplete = 'off';
        input.setAttribute('aria-label', `${field === 'mac' ? 'MAC addresses' : field === 'serial' ? 'Serial number' : 'Device name'} for row ${index+1}`);
        if (field === 'mac') input.setAttribute('aria-invalid', String(record.invalidMac));
        let editStarted = false;
        const applyEdit = () => {
          const currentValue = field === 'mac' ? record.rawMac : record[field];
          if (input.value === currentValue) return;
          if (!editStarted) { snapshot(); editStarted = true; }
          if (field === 'mac') {
            const validation = validateMacs(input.value);
            record.rawMac = input.value;
            record.macs = validation.macs;
            record.invalidMac = !validation.valid;
            input.setAttribute('aria-invalid', String(record.invalidMac));
          } else record[field] = input.value.trim();
          updateOutput();
          $('serial-count').textContent = new Set(records.map(r => r.serial).filter(Boolean)).size;
          $('mac-count').textContent = new Set(records.flatMap(r => r.macs)).size;
          persisted();
        };
        input.addEventListener('input', applyEdit);
        input.addEventListener('change', applyEdit);
        input.addEventListener('blur', () => {
          applyEdit();
          if (field === 'mac' && !record.invalidMac) {
            record.rawMac = record.macs.join('\n');
            input.value = record.rawMac;
          }
          editStarted = false;
        });
        td.append(input);
        tr.append(td);
      }
      const td = document.createElement('td');
      td.className = 'row-actions';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'remove-row';
      remove.textContent = '×';
      remove.setAttribute('aria-label',`Remove row ${index+1}`);
      remove.title = 'Remove device';
      remove.addEventListener('click', () => { snapshot(); records.splice(index,1); render(); toast('Device removed. Undo is available.'); });
      td.append(remove); tr.append(td); body.append(tr);
    });
    updateOutput();
    persisted();
  }

  function updateOutput() {
    const invalid = records.some(record => record.invalidMac);
    const empty = records.some(record => !record.serial.trim() && !record.macs.length && !record.invalidMac);
    $('validation-message').hidden = !invalid && !empty;
    $('validation-message').textContent = invalid ? 'Fix the highlighted MAC address before copying. Use 12 hexadecimal characters, with optional colons, hyphens, or dots.' : empty ? 'A row has no serial number or MAC address. Add an ID or remove that row before copying.' : '';
    const options = {
      fields:document.querySelector('input[name="export-fields"]:checked').value,
      format:$('export-format').value,
      headers:$('include-headers').checked,
      macStyle:$('mac-style').value,
      unique:$('unique-output').checked
    };
    const matching = records.filter(record => options.fields === 'serial' ? record.serial : options.fields === 'mac' ? record.macs.length : record.serial || record.macs.length);
    const output = matching.length && !invalid && !empty ? parser.formatRecords(matching.map(plainRecord),options) : '';
    $('output-text').value = output;
    $('copy-btn').disabled = !output;
    $('download-btn').disabled = !output;
    $('mac-style').disabled = options.fields === 'serial';
    const n = output ? output.split('\n').length - (options.headers ? 1 : 0) : 0;
    $('output-summary').textContent = invalid || empty ? 'Fix the list to enable copying' : output ? `${n} output row${n===1?'':'s'} · ready to copy` : records.length ? 'No IDs match the selected output' : 'No IDs added yet';
  }

  async function copyText(text, success = 'Copied to clipboard') {
    if (!text) return;
    try {
      if (!navigator.clipboard || !window.isSecureContext) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      toast(success);
    } catch (_) {
      const area = document.createElement('textarea');
      area.value = text; area.style.position = 'fixed'; area.style.opacity = '0';
      document.body.append(area); area.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } catch (_) { /* Manual fallback below. */ }
      area.remove();
      if (copied) toast(success);
      else {
        $('output-text').focus(); $('output-text').select();
        toast('Clipboard access is unavailable. Touch and hold the selected text to copy, or use Ctrl+C / Command+C.');
      }
    }
  }

  function download() {
    const content = $('output-text').value;
    if (!content) return;
    const format = $('export-format').value;
    const extension = format === 'text' ? 'txt' : format;
    const type = format === 'csv' ? 'text/csv' : format === 'tsv' ? 'text/tab-separated-values' : 'text/plain';
    const blob = new Blob([(format === 'text' ? '' : '\uFEFF') + content], {type:type+';charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = `device-ids-${new Date().toISOString().slice(0,10)}.${extension}`;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url),1000);
    toast('Your list is ready to download');
  }

  function renderPhotos() {
    const wrap = $('photo-preview'); wrap.replaceChildren(); wrap.hidden = !photos.length;
    photos.forEach((photo,index) => {
      const card = document.createElement('div'); card.className = 'photo-item';
      const img = document.createElement('img'); img.src = photo.url; img.alt = `Device label photo ${index+1}`;
      const label = document.createElement('p'); label.textContent = photo.file.name; label.title = photo.file.name;
      const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.disabled = scanning;
      remove.setAttribute('aria-label',`Remove photo ${index+1}`);
      remove.addEventListener('click',() => {
        URL.revokeObjectURL(photo.url); photos.splice(index,1); renderPhotos();
        if (!photos.length) { captureDraft = null; $('capture-review').hidden = true; }
      });
      card.append(img,label,remove); wrap.append(card);
    });
    $('scan-btn').disabled = !photos.length || scanning;
  }
  function clearPhotos() {
    photos.forEach(photo => URL.revokeObjectURL(photo.url));
    photos = [];
    renderPhotos();
  }
  function resetCaptureReview() {
    captureDraft = null;
    $('capture-form').reset();
    $('capture-mac').removeAttribute('aria-invalid');
    $('capture-review').hidden = true;
    $('capture-saved').hidden = true;
    $('capture-raw').textContent = '';
  }
  function canUsePhoto(file) {
    return window.DeviceOCR.acceptsFile(file) && file.size > 0 && file.size <= 25*1024*1024;
  }
  function addPhotos(files) {
    if (scanning) { toast('Finish or cancel the current scan before adding photos.'); return; }
    if (!files.length) return;
    resetCaptureReview();
    let rejected = 0;
    for (const file of files) {
      if (photos.length >= 10) { rejected++; continue; }
      if (!canUsePhoto(file)) { rejected++; continue; }
      photos.push({file,url:URL.createObjectURL(file)});
    }
    setTab('photo'); renderPhotos();
    message(rejected ? `${rejected} file(s) could not be added. Use JPG, PNG, WebP, or HEIC/HEIF under 25 MB, with up to 10 photos per batch. HEIC needs a browser that can open it, such as recent iPhone Safari.` : `${photos.length} photo(s) ready. Use a clear close-up, with one device per photo.`,rejected?'warning':'');
  }
  function capturePhoto(file) {
    if (scanning || !file) return;
    if (!canUsePhoto(file)) {
      message('This photo could not be opened. Use a JPG, PNG, WebP, or HEIC/HEIF photo under 25 MB.', 'warning');
      return;
    }
    resetCaptureReview();
    clearPhotos();
    photos.push({file,url:URL.createObjectURL(file)});
    setTab('photo'); renderPhotos();
    // This is called after the native camera has returned the selected photo.
    // Camera access itself is always started directly by a user gesture.
    scanPhotos({capture:true});
  }
  function setPhotoBusy(busy) {
    $('choose-photo').disabled = busy;
    $('photo-files').disabled = busy;
    $('camera-file').disabled = busy;
    $('take-photo').classList.toggle('is-disabled',busy);
    $('take-photo').setAttribute('aria-disabled',String(busy));
    $('retake-photo').disabled = busy;
    $('next-photo').disabled = busy;
    $('save-capture').disabled = busy;
  }
  function reviewCapture(text, lowConfidence, errorMessage, readMode) {
    captureDraft = {text};
    const result = parser.parseInput(text,{mode:readMode || mode()});
    const record = result.records.length === 1 ? result.records[0] : {device:'',serial:'',macs:[]};
    $('capture-device').value = record.device;
    $('capture-serial').value = record.serial;
    $('capture-mac').value = record.macs.join('\n');
    $('capture-raw').textContent = text || 'No text was recognized. You can enter the IDs from the photo above.';
    $('capture-review-note').textContent = errorMessage || (result.records.length > 1 ? 'More than one record was detected. Enter the IDs for this device below, or retake a close-up of one label.' : !result.records.length ? 'No complete IDs were found. Enter the IDs below, or retake the label photo.' : lowConfidence ? 'Some characters were unclear. Check every ID against the photo before saving.' : 'Check the serial number and MAC address against the photo, then save the device.');
    if (result.warnings.length && !errorMessage) $('capture-review-note').textContent += ' ' + result.warnings.slice(0,2).join(' ');
    $('capture-review').hidden = false;
    $('capture-saved').hidden = true;
    setTab('photo');
    $('capture-review').scrollIntoView({block:'nearest',behavior:'auto'});
    message('');
  }
  async function scanPhotos(options = {}) {
    if (!photos.length || scanning) return;
    const capture = options.capture === true;
    const readMode = mode();
    scanning = true; scanCancelled = false;
    setPhotoBusy(true);
    $('scan-btn').disabled = true;
    $('ocr-progress-wrap').hidden = false;
    renderPhotos(); message('');
    const texts = [];
    let errorMessage = '';
    let lowConfidence = false;
    try {
      for (let index = 0; index < photos.length; index++) {
        if (scanCancelled) break;
        const result = await window.DeviceOCR.recognize(photos[index].file,{onProgress:(ratio,status) => {
          $('ocr-progress').value = (index + Math.max(0,Math.min(1,ratio))) / photos.length;
          $('ocr-status').textContent = `Photo ${index+1}/${photos.length}: ${status}`;
        }});
        if (result.text.trim()) texts.push(result.text.trim().replace(/\n[ \t]*\n+/g,'\n'));
        if (result.confidence < 75) lowConfidence = true;
      }
    } catch (error) {
      errorMessage = error.name === 'AbortError' ? 'Photo reading cancelled.' : 'Photo reading could not finish. ' + error.message;
    } finally {
      scanning = false; setPhotoBusy(false);
      $('ocr-progress-wrap').hidden = true; renderPhotos();
    }
    if (capture && !scanCancelled) {
      reviewCapture(texts[0] || '',lowConfidence,errorMessage,readMode);
      toast(texts.length ? 'Photo read · review and save your device' : 'Enter the IDs or retake the photo');
      return;
    }
    if (texts.length) {
      const previous = $('source-text').value.trim();
      $('source-text').value = [previous,...texts].filter(Boolean).join('\n\n');
      setTab('text');
      message([`${texts.length} photo(s) read. Review and correct the text, then select “Extract & add to list”. Use Serial: and MAC: labels if the photo’s labels were missed.`,lowConfidence?'Some text was read with low confidence. Check every character against the label.':'Check the extracted IDs against the label, especially O/0 and I/1.',errorMessage],lowConfidence || errorMessage?'warning':'');
      toast('Photo text ready for review');
    } else message(errorMessage || 'No text was found. Try a closer, sharper image with good lighting, or enter the IDs manually.','warning');
  }

  function saveCapture(event) {
    event.preventDefault();
    if (scanning || !captureDraft) return;
    const serial = $('capture-serial').value.trim();
    const checked = validateMacs($('capture-mac').value);
    $('capture-mac').setAttribute('aria-invalid',String(!checked.valid));
    if (!checked.valid) {
      $('capture-review-note').textContent = 'Correct the MAC address before saving. Use 12 hexadecimal characters with optional colons, hyphens, or dots.';
      $('capture-mac').focus(); return;
    }
    if (!serial && !checked.macs.length) {
      $('capture-review-note').textContent = 'Enter a serial number, a MAC address, or both before saving.';
      $('capture-serial').focus(); return;
    }
    const keep = $('save-capture-locally').checked;
    if (keep) $('remember-list').checked = true;
    const result = addRecords([{device:$('capture-device').value.trim(),serial,macs:checked.macs}],true);
    if (result.limited) return;
    $('capture-review').hidden = true;
    $('capture-saved').hidden = false;
    const prefix = result.added ? 'Device added.' : 'This exact device is already in your list; no duplicate was added.';
    $('capture-saved-note').textContent = prefix + (keep && localSaveSucceeded ? ` Your list of ${records.length} device${records.length===1?'':'s'} is saved in this browser. Take the next photo or copy your list.` : keep ? ' The list is open for this session, but this browser could not save it. Copy or download it before closing the page.' : ' Your list is available for this session. Copy or download it before closing the page.');
    captureDraft = null;
    clearPhotos();
    $('capture-saved').scrollIntoView({block:'nearest',behavior:'auto'});
    toast(keep && localSaveSucceeded ? 'Device IDs saved on this browser' : 'Device IDs added to your list');
  }

  function changeRemember(keep, showToast = true) {
    $('remember-list').checked = keep;
    $('save-capture-locally').checked = keep;
    if (keep) {
      const saved = persisted();
      if (showToast) toast(saved ? 'Your list is saved on this browser' : 'This browser could not save the list. Please copy or download it.');
    } else {
      try { localStorage.removeItem(STORAGE_KEY); }
      catch (_) { if (showToast) toast('Could not remove the saved copy. Clear this site’s browser data if needed.'); return; }
      localSaveSucceeded = false;
      $('save-status').textContent = 'Not saved after closing';
      if (showToast) toast('Saved list removed from this browser; your open list is still available');
    }
  }

  document.querySelectorAll('[data-tab]').forEach((button,index,tabs) => {
    button.addEventListener('click',() => setTab(button.dataset.tab));
    button.addEventListener('keydown',event => {
      let next = index;
      if(event.key === 'ArrowRight') next = (index+1)%tabs.length;
      else if(event.key === 'ArrowLeft') next = (index+tabs.length-1)%tabs.length;
      else if(event.key === 'Home') next = 0;
      else if(event.key === 'End') next = tabs.length-1;
      else return;
      event.preventDefault(); setTab(tabs[next].dataset.tab,true);
    });
  });
  document.querySelectorAll('input[name="read-mode"]').forEach(input => input.addEventListener('change',() => {
    $('input-hint').textContent = mode() === 'serial' ? 'For an unlabeled serial list, use one value per line. Labeled text, CSV, TSV, and collector JSON also work.' : mode() === 'mac' ? 'Paste MAC addresses, ipconfig /all, getmac output, or a table. Colons, hyphens, dots, and 12-character MACs are supported.' : 'Use a blank line between devices. Label serial numbers with Serial: or S/N:. CSV, TSV, and collector JSON also work.';
    document.querySelector(`input[name="export-fields"][value="${mode()}"]`).checked = true;
    updateOutput();
  }));
  $('sample-btn').addEventListener('click',() => {
    if ($('source-text').value.trim()) { $('source-text').value += '\n\n' + sampleText; }
    else $('source-text').value = sampleText;
    message('Sample data added to the input. Select “Extract & add to list” to try it. All sample IDs are fictional.');
  });
  $('extract-btn').addEventListener('click',extract);
  $('source-text').addEventListener('keydown',event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); extract(); } });
  $('clear-input').addEventListener('click',() => { $('source-text').value = ''; message(''); });
  $('manual-form').addEventListener('submit',event => {
    event.preventDefault();
    const serial = $('manual-serial').value.trim();
    const checked = validateMacs($('manual-mac').value);
    if (!checked.valid) { message('Check the MAC address. Use 12 hexadecimal characters, with optional colons, hyphens, or dots.', 'warning'); $('manual-mac').focus(); return; }
    if (!serial && !checked.macs.length) { message('Enter a serial number, a MAC address, or both.', 'warning'); return; }
    const result = addRecords([{device:$('manual-device').value.trim(),serial,macs:checked.macs}],$('skip-duplicates').checked);
    if (result.limited) return;
    if (result.added) $('manual-form').reset();
    message(result.added ? 'Device added. Check the list, then copy the format you need.' : 'That exact device is already in the list.','');
    toast(result.added ? 'Device added' : 'Exact duplicate skipped');
  });
  $('dedupe-btn').addEventListener('click',() => {
    snapshot();
    const seen = new Set();
    const before = records.length;
    records = records.filter(record => { if(record.invalidMac) return true; const key=recordKey(record); if(seen.has(key)) return false; seen.add(key); return true; });
    render(); toast(`${before-records.length} exact duplicate(s) removed`);
  });
  $('clear-list').addEventListener('click',() => { snapshot(); records=[]; render(); toast('List cleared. Use Undo to restore it.'); });
  $('undo-btn').addEventListener('click',() => { if(history.length) { records = JSON.parse(history.pop()); render(); toast('Last list change undone'); } });
  $('remember-list').addEventListener('change',() => changeRemember($('remember-list').checked));
  $('save-capture-locally').addEventListener('change',() => changeRemember($('save-capture-locally').checked));
  ['export-format','mac-style','include-headers','unique-output'].forEach(id => $(id).addEventListener('change',updateOutput));
  document.querySelectorAll('input[name="export-fields"]').forEach(input => input.addEventListener('change',updateOutput));
  $('copy-btn').addEventListener('click',() => copyText($('output-text').value,'List copied · ready to paste'));
  $('download-btn').addEventListener('click',download);
  Object.entries(commandText).forEach(([type,text]) => $('command-'+type).textContent=text);
  document.querySelectorAll('.copy-command').forEach(button => button.addEventListener('click',() => copyText(commandText[button.dataset.command],'PowerShell command copied')));
  $('choose-photo').addEventListener('click',() => $('photo-files').click());
  $('photo-files').addEventListener('change',event => { addPhotos([...event.target.files]); event.target.value=''; });
  $('camera-file').addEventListener('change',event => {
    const file = event.target.files[0];
    event.target.value='';
    if (file) capturePhoto(file);
  });
  $('capture-form').addEventListener('submit',saveCapture);
  ['retake-photo','next-photo'].forEach(id => $(id).addEventListener('click',() => {
    if (!scanning) $('camera-file').click();
  }));
  const drop = $('photo-drop');
  ['dragenter','dragover'].forEach(type => drop.addEventListener(type,event => {event.preventDefault(); drop.classList.add('dragover');}));
  ['dragleave','drop'].forEach(type => drop.addEventListener(type,event => {event.preventDefault(); drop.classList.remove('dragover');}));
  drop.addEventListener('drop',event => addPhotos([...event.dataTransfer.files]));
  window.addEventListener('dragover',event => { if([...event.dataTransfer.types].includes('Files')) event.preventDefault(); });
  window.addEventListener('drop',event => { if([...event.dataTransfer.types].includes('Files')) event.preventDefault(); });
  document.addEventListener('paste',event => {
    const images = [...(event.clipboardData?.items || [])].filter(item => item.type.startsWith('image/')).map(item=>item.getAsFile()).filter(Boolean);
    if(images.length) { event.preventDefault(); addPhotos(images); }
  });
  $('scan-btn').addEventListener('click',() => scanPhotos({capture:photos.length === 1}));
  $('cancel-scan').addEventListener('click',() => {scanCancelled=true; window.DeviceOCR.cancel();});
  window.addEventListener('pagehide',event => { window.DeviceOCR.cancel(); if (!event.persisted) photos.forEach(photo=>URL.revokeObjectURL(photo.url)); });
  restore(); render();
  if (window.matchMedia('(max-width: 860px), (pointer: coarse)').matches) setTab('photo');
})();
