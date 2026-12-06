export async function api(path, options = {}) {
  const isForm = options.body instanceof FormData;
  const response = await fetch('/api' + path, {
    credentials: 'same-origin',
    ...options,
    headers: {
      'X-Requested-With': 'clarity',
      ...(!isForm && options.body ? {
        'Content-Type': 'application/json'
      } : {}),
      ...options.headers
    },
    body: options.body ? isForm ? options.body : JSON.stringify(options.body) : undefined
  });
  const data = await response.json().catch(error => {
    // Stopped while the body was arriving (「停止生成」): that is an abort,
    // not a malformed reply.
    if (options.signal?.aborted) throw error;
    return {
      error: '服务返回异常，请检查网站是否已启动'
    };
  });
  if (!response.ok) {
    const e = new Error(data.error || '请求失败');
    e.status = response.status;
    throw e;
  }
  return data;
}
export const typeLabels = {
  single: '单选题',
  multiple: '多选题',
  boolean: '判断题',
  blank: '填空题',
  order: '拖拽题',
  match: '连线题',
  definition: '名词解释',
  short: '简答题',
  drawing: '画图题'
};
export function download(data, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json'
  }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
