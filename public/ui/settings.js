import { icon } from './dom.js';

export function settingsDetails(title) {
  const details = document.createElement('details');
  details.className = 'settings-details';
  const summary = document.createElement('summary');
  summary.innerHTML = icon('chevron-right');
  const label = document.createElement('span');
  label.textContent = title;
  summary.append(label);
  details.append(summary);
  return details;
}

export const noteWriter = element => (text, failed = false) => {
  if (!element) return;
  element.textContent = text;
  element.classList.toggle('is-error', failed && Boolean(text));
};

export function fileDropButton(label, hint) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'file-dropzone';
  const text = document.createElement('span');
  text.className = 'file-dropzone-text';
  text.textContent = label;
  const suffix = document.createElement('span');
  suffix.className = 'file-dropzone-hint';
  suffix.textContent = hint;
  button.append(text, suffix);
  return button;
}

export function settingsList(labels) {
  const list = document.createElement('ul');
  list.className = 'settings-list';
  for (const label of labels) {
    const item = document.createElement('li');
    item.textContent = label;
    list.append(item);
  }
  return list;
}
