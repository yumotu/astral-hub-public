// Manifest v1 requires a function. The page never calls it.
export const functions = {
  unavailable: {
    execute() {
      throw Object.assign(new Error('请在插件页面选择本地摘要。'), { status: 403 });
    },
  },
};
