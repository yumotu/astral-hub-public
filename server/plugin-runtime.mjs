import { fail } from './accounts.mjs';
import { jsonSchemaToZod, pluginFunctionName } from '../shared/plugin-package.mjs';

// Keeps one entry per plugin function in the app_functions engine. The entries
// are rebuilt whenever packages change, so enabling, disabling, upgrading and
// uninstalling take effect without restarting the service.
export function createPluginRuntime(engine, { packages, runner }) {
  let registered = new Set();

  function entry(name, { pkg, fn }) {
    const schema = jsonSchemaToZod(fn.input);
    const invoke =
      (phase) =>
      async (ctx, input, id) =>
        runner.invoke(pkg, fn, phase, input, ctx, id);
    if (fn.confirmation !== 'required')
      return { name, description: fn.description, schema, execute: invoke('execute') };
    return {
      name,
      description: fn.description,
      schema,
      // The engine shows `preview` to the user and seals `private` until commit.
      prepare: async (ctx, input, id) => {
        const { title, text, ...prepared } = await invoke('prepare')(ctx, input, id);
        return { preview: { title, ...(text === undefined ? {} : { text }) }, private: prepared.private };
      },
      commit: (ctx, data, id) => runner.invoke(pkg, fn, 'commit', data, ctx, id),
    };
  }

  async function runPage(actor, pluginId, fnId, input) {
    const name = pluginFunctionName(pluginId, fnId);
    const def = packages
      .records()
      .flatMap((pkg) => pkg.manifest.functions.map((fn) => ({ pkg, fn, name: pluginFunctionName(pkg.id, fn.id) })))
      .find((item) => item.name === name);
    if (!def || !def.fn.expose.includes('page') || def.fn.confirmation !== 'none')
      throw fail(404, '这个功能不存在，或者不能在插件页运行。');
    const data = jsonSchemaToZod(def.fn.input).parse(input);
    return { result: await runner.invoke(def.pkg, def.fn, 'execute', data, { owner: actor.id, origin: 'page' }) };
  }

  return {
    sync() {
      const current = new Map();
      for (const pkg of packages.records())
        for (const fn of pkg.manifest.functions)
          current.set(pluginFunctionName(pkg.id, fn.id), { pkg, fn });
      for (const name of registered) engine.unregister(name);
      for (const [name, def] of current) engine.register(entry(name, def));
      registered = new Set(current.keys());
    },
    runPage,
  };
}
