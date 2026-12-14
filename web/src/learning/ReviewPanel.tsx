import { useLayoutEffect, useRef } from 'react';
import { ArrowRight, CalendarCheck, History, LoaderCircle } from 'lucide-react';
import type { useLearningReview } from '../learning-review-session';
import { reviewKey, type Answer, type Attempt, ROUND_SIZE } from '../learning-review';
import { Progress, LoadFailed } from './controls';
import { Exercise, ReviewFeedback, rich } from './Exercise';

export function ReviewPanel({
  review,
  viewKey,
  grade,
  filtered,
  paginated,
  generating,
  failed,
  retry,
  openCards,
}: {
  review: ReturnType<typeof useLearningReview>;
  viewKey: string;
  grade: (lessonId: string, questionId: string, answer: Answer, id: string, revision: number) => Promise<Attempt>;
  filtered: boolean;
  paginated: boolean;
  generating: boolean;
  failed: boolean;
  retry: () => void;
  openCards: () => void;
}) {
  const { active, next, result, round, total, full, history, offline, problem, loading, grading, note } = review;
  const current = active || next;
  const done = round.length;
  const finished = done > 0 && (full || (!next && (!active || !!result)));
  const heading = useRef<HTMLHeadingElement>(null);
  const focusOnChange = useRef(false);
  useLayoutEffect(() => {
    if (!focusOnChange.current) return;
    focusOnChange.current = false;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'start' });
  }, [active, result, problem, note]);

  const start = () => {
    focusOnChange.current = true;
    void review.proceed();
  };
  const prompt = !active ? '继续复习' : full ? '开始下一轮' : '下一题';
  return (
    <section className="learning-review" aria-label="继续复习">
      {offline && (
        <p className="learning-note" role="status">
          网络已断开。可以查看已加载的题目和反馈，恢复连接后再提交。
        </p>
      )}
      {current || done ? (
        <div
          className={`page-card learning-card learning-review-card${current?.source === 'wrong' && !result ? ' learning-wrong-item' : ''}`}
          data-resolved={current?.source === 'wrong' && !result ? 'false' : undefined}
        >
          <div className="learning-review-head">
            <h2 ref={heading} tabIndex={-1}>
              <CalendarCheck size={17} aria-hidden="true" />
              {finished ? '本轮完成' : result ? '本题反馈' : '继续复习'}
            </h2>
            <span role="status" className="learning-review-count">
              本轮已答 {done} / {total} 项
            </span>
          </div>
          <Progress done={done} total={total} label="本轮进度" />
          {result ? (
            <ReviewFeedback entry={result} />
          ) : current && (
            <>
              <div className="learning-review-context">
                <strong>{current.title}</strong>
                <p className="learning-note">{current.reason}</p>
              </div>
              {active ? (
                <>
                  {active.question.kind === 'short' && (
                    <p className="learning-note">提交问答题后会使用 AI 判题。</p>
                  )}
                  <Exercise
                    key={reviewKey(active.lessonId, active.question.id, active.question.revision)}
                    draftKey={viewKey + ':review:' + reviewKey(active.lessonId, active.question.id, active.question.revision)}
                    question={active.question}
                    review={{ offline, grading, reload: retry }}
                    onGrade={(answer, id) => {
                      focusOnChange.current = true;
                      return review.submit(() =>
                        grade(active.lessonId, active.question.id, answer, id, active.question.revision || 1),
                      );
                    }}
                  />
                </>
              ) : current.question && (
                <h3 className="learning-q-prompt">{rich(current.question.prompt)}</h3>
              )}
            </>
          )}
          {note && <p className="learning-note" role="status">{note}</p>}
          {problem && (
            <div className="page-alert" role="alert">
              <span>{problem}</span>
              <button type="button" className="page-link" onClick={retry}>重新加载</button>
            </div>
          )}
          {finished && (
            <p className="learning-note">
              本轮掌握 {round.filter((item) => item.result.passed).length} 题，未掌握的题可以在错题本中再练。
            </p>
          )}
          {result && next && (
            <p className="learning-note">{full ? '下一轮' : '接下来'} · {next.title}</p>
          )}
          {(!active || result) && next && (
            <button
              className="primary learning-review-next"
              type="button"
              onClick={start}
              disabled={loading || (offline && !next.question)}
            >
              {loading ? <LoaderCircle className="spin" size={16} /> : <ArrowRight size={16} />}
              {loading ? '正在读取题目' : problem ? '重试读取' : prompt}
            </button>
          )}
          {!active && (
            <p className="learning-note">
              每轮最多 {ROUND_SIZE} 项，先练较久没练的错题，再从探索卡片中选题。
              {paginated && '仅根据已加载的记录推荐。'}
            </p>
          )}
        </div>
      ) : failed ? (
        <LoadFailed what="复习记录" onRetry={retry} />
      ) : (
        <div className="page-card learning-card learning-empty">
          <strong ref={heading} tabIndex={-1}>
            {generating ? '探索练习正在生成' : filtered ? '没有符合筛选条件的题目' : '当前没有待复习的题目'}
          </strong>
          <p role="status">
            {note || (generating ? '可在下方查看生成进度。' : '可以先打开知识卡片，练习后再来复习。')}
          </p>
          <button type="button" className="secondary" onClick={openCards}>去知识卡片</button>
        </div>
      )}
      {history.length > 0 && (
        <section className="page-card learning-card learning-review-history" aria-label="回看作答">
          <h2><History size={16} aria-hidden="true" />回看作答 · {history.length}</h2>
          {history.slice().reverse().map((entry, index) => (
            <details key={entry.result.id}>
              <summary>
                第 {history.length - index} 题 · {entry.title} · {entry.result.passed ? '已掌握' : '待巩固'}
              </summary>
              <ReviewFeedback entry={entry} />
            </details>
          ))}
        </section>
      )}
    </section>
  );
}
