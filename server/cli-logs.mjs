import { stripVTControlCharacters } from 'node:util';

// Decode complete lines so escape sequences split across pipe chunks are safe.
export function readCliLogs(stream, receive) {
  let pending = '';
  stream.setEncoding('utf8');
  const emit = line => {
    const text = stripVTControlCharacters(line).trim();
    if (text) receive(text);
  };
  stream.on('data', chunk => {
    pending += chunk;
    let end;
    while ((end = pending.indexOf('\n')) !== -1) {
      emit(pending.slice(0, end));
      pending = pending.slice(end + 1);
    }
  });
  stream.on('end', () => { emit(pending); pending = ''; });
}
