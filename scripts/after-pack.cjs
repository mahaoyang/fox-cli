// Drops Chromium components this app never uses (no WebGPU/Vulkan, no software
// Vulkan renderer) so they are neither compressed nor installed.
const fs = require('node:fs');
const path = require('node:path');
const REMOVE = ['dxcompiler.dll', 'dxil.dll', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll'];
exports.default = async function afterPack(context) {
  for (const name of REMOVE) fs.rmSync(path.join(context.appOutDir, name), { force: true });
};
