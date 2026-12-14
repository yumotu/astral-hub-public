// Keep the scenario name separate from the original script's positional arguments and flags.
export async function runSuite(url, scenarios, [name, ...args] = process.argv.slice(2)) {
  if (name === '--list' && args.length === 0) {
    console.log(Object.keys(scenarios).join('\n'));
    return;
  }
  if (!Object.hasOwn(scenarios, name)) {
    console.error('用法：node ' + new URL(url).pathname + ' <场景> [原验收参数]');
    console.error('可选场景：' + Object.keys(scenarios).join(', '));
    process.exitCode = 2;
    return;
  }
  await scenarios[name](args);
}
