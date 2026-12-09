// Preloaded in every plugin process. The Node permission model of the
// production runtime does not restrict network access, so the public network
// entry points are wrapped and limited to the hosts a plugin declared. This is
// a guard against mistakes, not a boundary against deliberate code.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const net = require('node:net');
const dns = require('node:dns');
const dgram = require('node:dgram');

let hosts = [];
try {
  hosts = JSON.parse(process.env.ASTRAL_PLUGIN_NETWORK || '[]');
} catch {}
const allowed = new Set(Array.isArray(hosts) ? hosts.map((host) => String(host).toLowerCase()) : []);

const denied = (target) => {
  throw Object.assign(new Error(`插件没有声明访问这个地址的联网权限：${target}`), {
    code: 'ERR_PLUGIN_NETWORK',
  });
};
const check = (host) => {
  const name = String(host ?? 'localhost').replace(/^\[|\]$/g, '').toLowerCase();
  if (!allowed.has(name)) denied(host ?? 'localhost');
};

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === 'object' && first.path) denied('本机套接字');
  check(first && typeof first === 'object' ? first.host : (typeof args[1] === 'string' ? args[1] : undefined));
  return connect.apply(this, args);
};

const guarded = (object, names, argument = (args) => args[0]) => {
  for (const name of names) {
    const original = object?.[name];
    if (typeof original !== 'function') continue;
    object[name] = function (...args) {
      check(argument(args));
      return original.apply(this, args);
    };
  }
};
const resolvers = ['resolve4', 'resolve6', 'resolveAny', 'resolveCname', 'resolveMx', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTxt', 'reverse'];
guarded(dns, ['lookup', ...resolvers]);
guarded(dns.promises, ['lookup', ...resolvers]);
guarded(dns.Resolver?.prototype, resolvers);
guarded(dns.promises?.Resolver?.prototype, resolvers);

const createSocket = dgram.createSocket;
dgram.createSocket = function (...args) {
  const socket = createSocket.apply(this, args);
  const send = socket.send;
  socket.send = function (...parts) {
    const address = typeof parts[0] === 'object' && parts[0] !== null ? parts[0] : {};
    const host = address.hostname ?? address.host ?? (typeof parts[parts.length - 1] === 'string' ? parts[parts.length - 1] : undefined);
    if (host !== undefined) check(host);
    return send.apply(this, parts);
  };
  return socket;
};

const nativeFetch = globalThis.fetch;
globalThis.fetch = async function (input, options) {
  check(new URL(input instanceof Request ? input.url : String(input)).hostname);
  return nativeFetch(input, options);
};

globalThis[Symbol.for('astral.pluginNetGuard')] = { version: 1 };
