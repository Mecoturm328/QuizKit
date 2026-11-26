const read = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(new Error('图片读取失败，请重新选择'));
  reader.readAsDataURL(file);
});
export async function readAnswerImage(file) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 10_000_000) throw new Error('请选择 10 MB 以内的 PNG、JPEG 或 WebP 图片');
  const alt = file.name.slice(0, 200);
  if (file.size <= 1_400_000) return {
    src: await read(file),
    alt
  };
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height)),
      canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [.88, .75, .6]) {
      const src = canvas.toDataURL('image/jpeg', quality);
      if ((src.length - src.indexOf(',') - 1) * .75 <= 1_400_000) return {
        src,
        alt
      };
    }
    throw new Error('这张图片仍然过大，请裁剪到答题区域后上传');
  } finally {
    bitmap.close();
  }
}
