/**
 * 粘贴时剪贴板里要当附件发的图片、文件（截图、复制的图片、在文件夹里复制的文件）。
 * 从 Excel、Word、网页复制的表格和文字，剪贴板里常常同时带一张「渲染图」，这时照常粘成文字，返回空。
 */
export function clipboardFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  let files = Array.from(data.files);
  if (!files.length) {
    // 有的浏览器只把截图放在 items 里
    files = Array.from(data.items)
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((f): f is File => !!f);
  }
  if (!files.length) return [];
  const text = data.getData("text/plain");
  if (text.trim() && data.types.includes("text/html")) return [];
  return files;
}

/** 光标在可以打字的地方（输入框、下拉框、可编辑区域）：粘贴交给它自己处理 */
export function isEditable(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}
