// 当前助手首屏会读取连接与对话列表。用临时空库走真实处理器，禁止连接任何主机。
export function emptyRemote() {
  const offline = () => { throw new Error('离线壳层夹具禁止访问外部工作区'); };
  return { enabled: true, chatEnabled: true, managed: null, allowedOrigins: [], fetch: offline, connect: offline };
}
