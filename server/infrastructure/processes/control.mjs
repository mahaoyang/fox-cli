// Process stop/wait mechanics; connection error policy is supplied by the caller.
export function createProcessControl({ defaultGroup, onStop = () => {} }) {
  function stopChild(group, id, signal = 'SIGTERM') {
    onStop(group, id);
    const child = group.get(id);
    if (child) { child.kill(signal); group.delete(id); }
  }
  async function stopAndWait(id, group = defaultGroup) {
    const child = group.get(id);
    if (!child) return;
    if (child.exitCode != null || child.signalCode != null) { stopChild(group, id); return; }
    await new Promise((resolve, reject) => {
      let timer;
      const exited = () => { clearTimeout(timer); resolve(); };
      child.once('exit', exited);
      timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      try { stopChild(group, id); }
      catch (error) { clearTimeout(timer); child.removeListener('exit', exited); reject(error); }
    });
  }
  return { stopChild, stopAndWait };
}
