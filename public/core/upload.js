export function uploadWithProgress(url, { body, headers = {}, onProgress, onProcessing }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    let lastPercent = -1;
    xhr.upload.onprogress = event => {
      if (!event.lengthComputable || !event.total) return;
      const percent = Math.min(100, Math.floor(100 * event.loaded / event.total));
      if (percent !== lastPercent) {
        lastPercent = percent;
        onProgress?.(percent);
      }
    };
    xhr.upload.onload = () => onProcessing?.();
    xhr.onerror = () => reject(new Error('网络错误，导入请求失败'));
    xhr.onabort = () => reject(new Error('导入请求已取消'));
    xhr.onload = () => {
      let data;
      try { data = JSON.parse(xhr.responseText); }
      catch { data = {}; }
      resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data });
    };
    xhr.send(body);
  });
}
