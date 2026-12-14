import { createElement as h, type ChangeEvent, type KeyboardEvent } from 'react';
import { Search } from 'lucide-react';
import { TimelineList } from '../PersonalAgentPage';
import { PaDialog } from './Dialog';
import { kinds, timelineKinds } from './projection';
import type { Kind } from './types';
import { actions, button, fallback, notice, SourcesNotice } from './ui';
import type { Workspace } from './workspace';

export function renderRecall(workspace: Workspace) {
  const { view, available, projection, source, recallState } = workspace;
  const { openSource, sourceFeedback, openMemorySettings } = source;
  const {
    kind,
    recallQuery,
    setRecallQuery,
    findTrigger,
    filterTimeline,
    changeView,
    visibleItems,
  } = recallState;

  return (
    view === 'chronicle' &&
    h(PaDialog, {
      title: '回忆',
      onClose: () => changeView('home'),
      priority: 105,
      children: h(
        'section',
        { className: 'pa-chronicle', 'aria-label': '时间线' },
        h(
          'div',
          { className: 'pa-filters', role: 'group', 'aria-label': '筛选时间线' },
          button('全部', () => filterTimeline(''), { 'aria-pressed': !kind }),
          ...Object.entries(timelineKinds).map(([id, name]) =>
            button(name, () => filterTimeline(id as Kind), {
              key: id,
              'aria-pressed': kind === id,
            }),
          ),
        ),
        actions(
          h(
            'button',
            {
              ref: findTrigger,
              type: 'button',
              className: 'pa-recall-toggle',
              'aria-expanded': recallQuery !== null,
              'aria-label': '查找回忆',
              onClick: () => setRecallQuery(recallQuery === null ? '' : null),
            },
            h(Search, { size: 16, 'aria-hidden': true }),
            '查找',
          ),
          button('刷新', projection.reload, { disabled: !available || projection.loading }),
          button('管理记忆', openMemorySettings, { disabled: !available }),
        ),
        recallQuery !== null &&
          h(
            'div',
            { className: 'pa-recall-find', role: 'search' },
            h('input', {
              type: 'search',
              autoFocus: true,
              autoComplete: 'off',
              maxLength: 120,
              'aria-label': '查找已加载的回忆',
              placeholder: '查找标题或摘要',
              value: recallQuery,
              onChange: (event: ChangeEvent<HTMLInputElement>) =>
                setRecallQuery(event.target.value),
              onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
                if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                if (recallQuery) setRecallQuery('');
                else {
                  setRecallQuery(null);
                  findTrigger.current?.focus();
                }
              },
            }),
            projection.timeline &&
              h(
                'small',
                { role: 'status' },
                (visibleItems.length ? `匹配 ${visibleItems.length} 条` : '没有匹配的记录') +
                  ` · 仅查找已加载的 ${projection.timeline.items.length} 条` +
                  (projection.timeline.next ? '，还有更早的记录' : ''),
              ),
          ),
        projection.outdated &&
          h('small', { role: 'status' }, '时间线可能有更新，刷新后从最新记录开始。'),
        h(SourcesNotice, { sources: projection.timeline?.sources }),
        projection.error && notice(projection.error, button('重试', projection.reload)),
        projection.loading && fallback(),
        !available && notice('连接服务器后可查看回忆。'),
        projection.timeline &&
          (visibleItems.length
            ? h(TimelineList, { items: visibleItems, labels: kinds, open: openSource })
            : recallQuery === null && notice('这个时间线里还没有记录。')),
        projection.pageFailure &&
          notice(
            projection.pageFailure.message,
            projection.loadMore
              ? button('重试', projection.loadMore)
              : button('刷新时间线', projection.reload),
          ),
        !projection.pageFailure &&
          projection.loadMore &&
          actions(
            button('加载更多', projection.loadMore, {
              disabled: projection.loading || !available,
            }),
          ),
        sourceFeedback && h('div', { className: 'pa-recall-feedback' }, sourceFeedback),
      ),
    })
  );
}
