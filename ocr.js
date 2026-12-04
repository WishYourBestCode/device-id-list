/* Photo OCR runs entirely in this browser. Only the pinned OCR engine/model
 * files are downloaded. Images and recognized text are never uploaded.
 * API: DeviceOCR.recognize(file, { onProgress }) -> { text, confidence }
 *      DeviceOCR.cancel() -> boolean
 *      DeviceOCR.acceptsFile(file) -> candidate photo format (size checked later)
 */
(function (root) {
  'use strict';

  const ASSETS = Object.freeze({
    library: 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js',
    worker: 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js',
    core: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0',
    language: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int'
  });
  const MAX_BYTES = 25 * 1024 * 1024;
  const MAX_PIXELS = 64 * 1000 * 1000;
  const MAX_EDGE = 2600;
  const TIMEOUT_MS = 150000;
  let active = null;

  function acceptsFile(file) {
    if (!(file instanceof Blob)) return false;
    const type = String(file.type || '').split(';')[0].trim();
    const name = typeof file.name === 'string' ? file.name : '';
    // Native camera/library pickers may omit the MIME type, or return a
    // generic one. Let the browser's image decoder validate known extensions.
    return /^image\/(png|jpe?g|webp|hei[cf](?:-sequence)?)$/i.test(type)
      || /\.(png|jpe?g|webp|hei[cf])$/i.test(name);
  }

  function isApplePhoto(file) {
    return /^image\/hei[cf](?:-sequence)?(?:;|$)/i.test(file.type || '')
      || /\.hei[cf]$/i.test(file.name || '');
  }

  function error(message, name) {
    const result = new Error(message);
    result.name = name || 'Error';
    return result;
  }

  function progress(job, ratio, message) {
    if (job.done) return;
    job.ratio = Math.max(job.ratio || 0, Math.min(1, Number(ratio) || 0));
    if (typeof job.onProgress === 'function') {
      // A presentation callback must not stop recognition or hide cleanup.
      try { job.onProgress(job.ratio, message); } catch (_) { /* UI callback */ }
    }
  }

  function releaseImage(job) {
    if (job.image) {
      job.image.onload = null;
      job.image.onerror = null;
      job.image.src = '';
      job.image = null;
    }
    if (job.imageUrl) {
      URL.revokeObjectURL(job.imageUrl);
      job.imageUrl = null;
    }
    if (job.canvas) {
      job.canvas.width = 0;
      job.canvas.height = 0;
      job.canvas = null;
    }
  }

  function dispose(job) {
    clearTimeout(job.timeout);
    clearTimeout(job.decodeTimeout);
    releaseImage(job);
    if (job.runnerUrl) URL.revokeObjectURL(job.runnerUrl);
    if (job.runner) {
      const runner = job.runner;
      job.runner = null;
      runner.onerror = null;
      // The runner tracks its child worker so even a stalled model
      // initialization can be cancelled. A hard stop covers import failures.
      const hardStop = setTimeout(() => runner.terminate(), 100);
      runner.onmessage = function (event) {
        if (event.data && event.data.type === 'stopped') {
          clearTimeout(hardStop);
          runner.terminate();
        }
      };
      try { runner.postMessage({ type: 'stop' }); }
      catch (_) { clearTimeout(hardStop); runner.terminate(); }
    }
  }

  function finish(job, value, failed) {
    if (job.done) return;
    job.done = true;
    dispose(job);
    if (active === job) active = null;
    if (failed) job.reject(value);
    else job.resolve(value);
  }

  function prepareImage(file, job) {
    return new Promise((resolve, reject) => {
      function failPreparation(message) {
        clearTimeout(job.decodeTimeout);
        reject(error(message, 'ImageError'));
      }
      const image = new Image();
      job.image = image;
      job.imageUrl = URL.createObjectURL(file);
      job.decodeTimeout = setTimeout(() => {
        failPreparation('The photo took too long to open. Try a smaller photo cropped close to the label, or use a screenshot.');
      }, 30000);
      image.onerror = () => {
        failPreparation(isApplePhoto(file)
          ? 'This browser could not open the HEIC/HEIF photo. Try Safari on a recent iPhone, or use a JPG/PNG copy or screenshot of the label.'
          : 'This photo could not be opened. Try another photo, or use a JPG, PNG or WebP copy.');
      };
      image.onload = () => {
        if (job.done) return;
        try {
          const width = image.naturalWidth;
          const height = image.naturalHeight;
          if (!width || !height || width * height > MAX_PIXELS) {
            failPreparation('The photo is too large to process safely. Crop it to the device label first.');
            return;
          }
          const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
          const canvas = document.createElement('canvas');
          job.canvas = canvas;
          canvas.width = Math.max(1, Math.round(width * scale));
          canvas.height = Math.max(1, Math.round(height * scale));
          const context = canvas.getContext('2d');
          if (!context) {
            failPreparation('This browser could not prepare the photo. You can still paste the IDs as text.');
            return;
          }
          // Flatten transparency to white; do not alter characters or invent IDs.
          context.fillStyle = '#fff';
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          canvas.toBlob((blob) => {
            if (job.done) return;
            if (blob) {
              clearTimeout(job.decodeTimeout);
              // iPhone photos may decode to tens of megapixels. Release that
              // source and the canvas before allocating the OCR engine/model.
              releaseImage(job);
              resolve(blob);
            } else {
              failPreparation('The photo could not be prepared. Try a smaller photo or a screenshot of the label.');
            }
          }, 'image/png');
        } catch (_) {
          failPreparation('The photo could not be prepared. Try a smaller image cropped to the label.');
        }
      };
      image.src = job.imageUrl;
    });
  }

  // This function becomes the contents of a private, local Blob worker.
  // Keeping engine loading off the page also lets Cancel release model loads.
  function runnerMain(assets) {
    'use strict';
    let stopped = false;
    let started = false;
    const children = new Set();
    const objectUrls = new Set();
    const NativeWorker = self.Worker;
    const originalCreateObjectURL = URL.createObjectURL.bind(URL);

    function cleanUp() {
      stopped = true;
      children.forEach((child) => child.terminate());
      children.clear();
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
      objectUrls.clear();
    }

    function fail(message) {
      if (stopped) return;
      cleanUp();
      self.postMessage({ type: 'failure', message: message });
    }

    // These replacements are confined to this disposable worker, never to
    // the webpage. Tesseract's initialization promise exposes no early handle.
    if (NativeWorker) {
      self.Worker = class ManagedWorker extends NativeWorker {
        constructor(url, options) {
          super(url, options);
          children.add(this);
        }
      };
    }
    URL.createObjectURL = function (blob) {
      const url = originalCreateObjectURL(blob);
      objectUrls.add(url);
      return url;
    };

    self.onmessage = async function (event) {
      if (event.data && event.data.type === 'stop') {
        cleanUp();
        self.postMessage({ type: 'stopped' });
        self.close();
        return;
      }
      if (started || stopped || !event.data || event.data.type !== 'read') return;
      started = true;
      try {
        if (!NativeWorker) throw new Error('This browser does not support photo reading.');
        self.postMessage({ type: 'progress', ratio: 0.08, message: 'Downloading the photo reader…' });
        importScripts(assets.library);
        const worker = await self.Tesseract.createWorker('eng', 1, {
          workerPath: assets.worker,
          corePath: assets.core,
          langPath: assets.language,
          cacheMethod: 'write',
          logger: function (entry) {
            if (stopped) return;
            const fraction = Number(entry.progress) || 0;
            const status = entry.status || '';
            let ratio = 0.15;
            let message = 'Starting the photo reader…';
            if (status.indexOf('language') !== -1) {
              ratio = 0.18 + fraction * 0.2;
              message = 'Loading the English text model…';
            } else if (status.indexOf('initializ') !== -1) {
              ratio = 0.4 + fraction * 0.08;
            } else if (status === 'recognizing text') {
              ratio = 0.5 + fraction * 0.48;
              message = 'Reading the device label…';
            }
            self.postMessage({ type: 'progress', ratio: ratio, message: message });
          },
          errorHandler: function () {
            fail('The photo reader could not load or read this image. Check your connection, then try again. You can also paste the IDs as text.');
          }
        });
        if (stopped) { await worker.terminate(); return; }
        await worker.setParameters({
          tessedit_pageseg_mode: '11',
          preserve_interword_spaces: '1'
        });
        if (stopped) return;
        const result = await worker.recognize(new Uint8Array(event.data.buffer), {}, { text: true });
        if (stopped) return;
        const text = typeof result.data.text === 'string' ? result.data.text : '';
        const confidence = Number(result.data.confidence);
        await worker.terminate();
        cleanUp();
        self.postMessage({
          type: 'result',
          text: text,
          confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(100, confidence)) : 0
        });
      } catch (_) {
        fail('The photo reader could not load or read this image. Check your connection and try a clear JPG or PNG. You can also paste the IDs as text.');
      }
    };
  }

  function startRunner(blob, job) {
    return blob.arrayBuffer().then((buffer) => {
      if (job.done) return;
      const source = '(' + runnerMain.toString() + ')(' + JSON.stringify(ASSETS) + ');';
      job.runnerUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      const runner = new Worker(job.runnerUrl);
      job.runner = runner;
      runner.onmessage = function (event) {
        const data = event.data || {};
        if (job.done) return;
        if (data.type === 'progress') progress(job, data.ratio, data.message);
        if (data.type === 'failure') finish(job, error(data.message, 'OCRError'), true);
        if (data.type === 'result') {
          progress(job, 1, 'Photo read. Review the text before adding it.');
          finish(job, { text: data.text, confidence: data.confidence }, false);
        }
      };
      runner.onerror = function (event) {
        if (event && event.preventDefault) event.preventDefault();
        finish(job, error('Photo reading is unavailable in this browser or network. Try another browser, or paste the IDs as text.', 'OCRError'), true);
      };
      runner.postMessage({ type: 'read', buffer: buffer }, [buffer]);
    });
  }

  function recognize(file, options) {
    if (active) return Promise.reject(error('A photo is already being read. Wait for it to finish, or cancel it first.', 'BusyError'));
    if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') {
      return Promise.reject(error('This browser does not support photo reading. Paste the IDs as text instead.', 'NotSupportedError'));
    }
    if (!acceptsFile(file)) {
      return Promise.reject(error('Choose a photo from your camera or photo library: JPG, PNG, WebP, HEIC or HEIF.', 'FileError'));
    }
    if (!file.size || file.size > MAX_BYTES) {
      return Promise.reject(error('Choose a photo smaller than 25 MB, cropped close to the label.', 'FileError'));
    }
    const job = { done: false, ratio: 0, onProgress: options && options.onProgress };
    const promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
    active = job;
    job.timeout = setTimeout(() => {
      finish(job, error('Photo reading took too long and was stopped. Try a smaller, clearer photo or check your connection.', 'TimeoutError'), true);
    }, TIMEOUT_MS);
    progress(job, 0.02, 'Preparing your photo…');
    prepareImage(file, job).then((blob) => startRunner(blob, job)).catch((reason) => finish(job, reason, true));
    return promise;
  }

  function cancel() {
    if (!active) return false;
    finish(active, error('Photo reading cancelled.', 'AbortError'), true);
    return true;
  }

  root.DeviceOCR = Object.freeze({
    recognize: recognize,
    cancel: cancel,
    acceptsFile: acceptsFile,
    isBusy: function () { return Boolean(active); }
  });
}(typeof window !== 'undefined' ? window : globalThis));
