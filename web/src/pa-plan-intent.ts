// Explicit plan requests only. Questions about the calendar remain read-only lookups.
export function planIntent(text: string, canAdjust: boolean, dedicated = false) {
  const goal = text.normalize('NFKC').trim();
  const adjustment = goal.match(
    /^(?:把(?:时间|预算|时长))?(?:改成|改为|缩到|换成|调整到|只剩|还剩|只有|压缩到|压到|只要|调整为|make it|change to)\s*(\d+(?:\.\d+)?|半)\s*(分钟|小时|minutes?|mins?|hours?)[了吧。.!！ ]*$/iu,
  );
  if (canAdjust && adjustment) {
    const value = adjustment[1] === '半' ? 0.5 : Number(adjustment[1]);
    const budget = value * (/小时|hour/iu.test(adjustment[2]) ? 60 : 1);
    return { kind: 'adjust', budget } as const;
  }
  const duration = /(?:\d|半|一|两|三)\s*(?:分钟|小时|mins?\b|minutes?\b|hours?\b)/iu.test(goal);
  const request =
    /(?:帮我|给我|替我|请|怎么|如何|重新|为我)\s*(?:把.{0,35})?(?:安排|排一?下|排个|排个?序|规划|分配|计划)|(?:制定|做|拟)(?:一?个|一?份)?.{0,12}(?:计划|安排)|(?:plan|schedule) (?:my|the next|my next)/iu.test(
      goal,
    );
  if (
    dedicated ||
    (!/不要|不用|别帮|取消|改期|删除|移除|改到/.test(goal) &&
      ((duration && /规划|安排|做什么|怎么用|先做|plan|schedule/i.test(goal)) ||
        (request &&
          /明日|明天|今天|今日|任务|日程|待办|空档|时间|一天|上午|下午|今晚|tonight|tomorrow|today/i.test(
            goal,
          ))))
  )
    return { kind: 'plan' } as const;
  return undefined;
}
