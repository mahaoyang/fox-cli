// Fox defaults, not provider/model limits. Providers override documented rules.
export default Object.freeze({
  id: 'generic',
  resizeMaxEdge: 1568,
  resizeMaxPixels: 1568 * 1568,
  resizeDecodePixels: 40 * 1024 * 1024,
  inlineTextBytes: 64 * 1024,
  inlineImageBytes: 10 * 1024 * 1024,
  maxImages: Infinity,
  preferLocalImagePath: false,
  pathFallbackUploadBytes: 64 * 1024,
  uploadBytes: 10 * 1024 * 1024,
  maxMappedFiles: 20,
  expandedPromptBytes: 30 * 1024 * 1024,
  textLimitBasis: 'Fox 通用文本上下文预算',
  imageLimitBasis: 'Fox 通用图片传输预算；实际能力以运行时声明为准',
});
