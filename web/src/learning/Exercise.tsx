import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, CircleAlert, CircleCheck, LoaderCircle } from 'lucide-react';
import { PiMarkdown } from '../PiMarkdown';
import type { QuizPhase } from '../learning-next-question';
import {
  clearConfirmedAnswer,
  type Question,
  type Answer,
  type Attempt,
  type Reviewed,
} from '../learning-review';
import { Pill } from './controls';

const LETTERS = 'ABCDEFGH';

const lastChoice = (attempt?: Attempt) =>
  attempt && 'choiceIndex' in attempt.answer ? attempt.answer.choiceIndex : null;
const lastText = (attempt?: Attempt) =>
  attempt && 'text' in attempt.answer ? attempt.answer.text : '';
/** 题干和选项里用反引号包住的内容显示为等宽的代码样式。 */
export function rich(text: string) {
  return text.split(/(`[^`]+`)/).map((part, index) =>
    index % 2 ? (
      <code className="learning-code" key={index}>
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  );
}

function Explain({ result, question, id }: { result?: Attempt; question: Question; id: string }) {
  const [open, setOpen] = useState(false);
  if (!result) return null;
  const options = result.question?.options || question.options || [];
  return (
    <>
      <div className="learning-q-foot">
        <button
          type="button"
          className="page-link"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          <span>{open ? '收起解析' : '查看解析'}</span>
          <span className="learning-link-chevron" aria-hidden="true">
            <ChevronDown />
          </span>
        </button>
      </div>
      <div className="learning-explain-box" id={id} hidden={!open}>
        <b>答案与解析</b>
        {result.correctIndex !== undefined && (
          <p>
            <span className="learning-explain-label">正确答案</span>
            {LETTERS[result.correctIndex]}. {options[result.correctIndex]}
          </p>
        )}
        <PiMarkdown text={result.explanation} />
        {result.referenceAnswer && (
          <>
            <p>
              <span className="learning-explain-label">参考回答</span>
            </p>
            <PiMarkdown text={result.referenceAnswer} />
          </>
        )}
        {result.rubric && (
          <ul className="learning-rubric">
            {result.rubric.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

export function Exercise({
  question,
  latest,
  onGrade,
  draftKey,
  review,
  hidden,
  onPhase,
  index,
}: {
  question: Question;
  latest?: Attempt;
  onGrade: (answer: Answer, id: string) => Promise<Attempt>;
  draftKey: string;
  hidden?: boolean;
  onPhase?: (question: Question, phase?: QuizPhase) => void;
  review?: { offline: boolean; grading: boolean; reload: () => void };
  /** 有序号时显示题号、题型和作答状态（课程里）；没有时只显示题目（错题本里）。 */
  index?: number;
}) {
  const [draft] = useState(() => {
    try {
      const value = JSON.parse(sessionStorage.getItem(draftKey) || '{}');
      return latest && value?.attempt?.id === latest.id ? {} : value || {};
    } catch {
      return {};
    }
  });
  // 上一次判题未收到回执时，旧成绩不能锁住新答卷或迫使重试换号。
  const pending = !!draft.attempt?.id && draft.attempt.signature === JSON.stringify(
    question.kind === 'choice' ? { choiceIndex: draft.choice } : { text: draft.text },
  );
  const [choice, setChoice] = useState<number | null>(
      draft.choice !== undefined ? draft.choice : lastChoice(latest),
    ),
    [text, setText] = useState<string>(
      draft.text !== undefined ? draft.text : lastText(latest),
    ),
    [result, setResult] = useState(pending ? undefined : latest),
    [submitting, setBusy] = useState(false),
    [error, setError] = useState(pending ? '上次判题结果待核对。保持原答案提交会沿用原编号。' : '');
  const attempt = useRef<{ signature: string; id: string } | null>(draft.attempt || null),
    group = useId(),
    explainId = useId();
  // Refresh a confirmed grade in place. A response for another attempt
  // must never replace an open draft.
  useEffect(() => {
    if (!latest || submitting) return;
    if (attempt.current?.id === latest.id) {
      attempt.current = null;
      setError('');
      setResult(latest);
    } else if (!attempt.current && result) setResult(latest);
  }, [latest?.id, submitting]);
  function save() {
    try {
      if (review && choice === null && !text) {
        sessionStorage.removeItem(draftKey);
        return;
      }
      sessionStorage.setItem(draftKey, JSON.stringify({ choice, text, attempt: attempt.current }));
    } catch {}
  }
  useEffect(() => {
    if (!result) save();
    else {
      try { clearConfirmedAnswer(sessionStorage, draftKey, result.id); } catch {}
    }
  }, [draftKey, choice, text, result]);
  const answer: Answer = question.kind === 'choice' ? { choiceIndex: choice ?? -1 } : { text };
  const valid = question.kind === 'choice' ? choice !== null : !!text.trim();
  // 已有判题结果时先锁定选项，重新作答后才能改选。
  const busy = submitting || !!review?.grading;
  const locked = busy || !!result;
  const state = !result ? 'none' : result.passed ? 'correct' : 'wrong';
  // Only the lesson navigator needs this signal. Keep drafts and answers in Exercise.
  const phase = submitting ? 'grading' : error ? 'pending'
    : result && !latest ? (result.passed ? 'passed' : 'failed') : undefined;
  useLayoutEffect(() => {
    if (!onPhase || !phase) return;
    onPhase(question, phase);
    return () => onPhase(question);
  }, [onPhase, question, phase]);
  async function submit() {
    const signature = JSON.stringify(answer);
    if (attempt.current?.signature !== signature)
      attempt.current = { signature, id: crypto.randomUUID() };
    save();
    setBusy(true);
    setError('');
    try {
      const submittedId = attempt.current.id;
      const confirmed = await onGrade(answer, submittedId);
      if (confirmed.id !== submittedId) throw new Error('答题回执不匹配，请核对后重试。');
      // This attempt can settle after navigating away or starting a new draft.
      try { clearConfirmedAnswer(sessionStorage, draftKey, submittedId); } catch {}
      if (attempt.current?.id !== submittedId) return;
      attempt.current = null;
      setResult(confirmed);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  // 重新作答保留原来的选择，方便对照修改；只换掉判题请求的编号。
  function reset() {
    setResult(undefined);
    setError('');
    attempt.current = null;
    save();
  }
  // Keep the in-flight attempt and unsaved input alive without rendering hidden answers.
  if (hidden) return null;
  return (
    <article
      className="learning-q"
      data-state={state}
      tabIndex={index === undefined ? undefined : -1}
      aria-label={index === undefined ? question.prompt : `第 ${index + 1} 题：${question.prompt}`}
    >
      {index !== undefined && (
        <div className="learning-q-head">
          <span className="learning-q-no" aria-hidden="true">
            {String(index + 1).padStart(2, '0')}
          </span>
          <span className="learning-q-kind">{question.kind === 'choice' ? '单项选择' : '问答题'}</span>
          <span className="learning-q-status">
            {state === 'none' ? (
              <Pill>{submitting ? '判题中' : error ? '待核对' : '未作答'}</Pill>
            ) : state === 'correct' ? (
              <Pill tone="success">已掌握</Pill>
            ) : (
              <Pill tone="danger">待巩固</Pill>
            )}
          </span>
        </div>
      )}
      <h3 className="learning-q-prompt">{rich(question.prompt)}</h3>
      {question.kind === 'choice' ? (
        <fieldset disabled={locked} className="learning-options">
          <legend className="sr-only">选择一个答案</legend>
          {question.options?.map((option, i) => {
            const picked = (result ? lastChoice(result) : choice) === i,
              right = !!result && result.correctIndex === i,
              wrong = !!result && picked && !result.passed;
            return (
              <label
                key={i}
                className="learning-option"
                data-correct={right ? 'true' : undefined}
                data-pressed={picked ? 'true' : undefined}
              >
                <input
                  type="radio"
                  name={group}
                  checked={picked}
                  onChange={() => setChoice(i)}
                />
                <span className="learning-option-key" aria-hidden="true">
                  {LETTERS[i]}
                </span>
                <span className="learning-option-text">{rich(option)}</span>
                {(right || wrong) && (
                  <span className="learning-option-mark" aria-hidden="true">
                    {right ? <CircleCheck /> : <CircleAlert />}
                  </span>
                )}
              </label>
            );
          })}
        </fieldset>
      ) : (
        <div className="learning-short">
          <label className="field-label" htmlFor={explainId + '-answer'}>
            你的回答
          </label>
          <textarea
            id={explainId + '-answer'}
            aria-label="你的回答"
            className="standard-input"
            rows={3}
            maxLength={6000}
            value={result ? lastText(result) : text}
            onChange={(e) => setText(e.target.value)}
            disabled={locked}
            placeholder="用自己的话解释，也可以举例说明。"
          />
        </div>
      )}
      {!result && (
        <div className="learning-q-actions">
          <button
            type="button"
            className="primary"
            disabled={busy || !valid || review?.offline}
            onClick={() => void submit()}
          >
            {busy ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : null}
            {busy ? '正在判题' : '提交答案'}
          </button>
          {error && (
            <button type="button" className="secondary" disabled={busy} onClick={reset}>
              重新作答
            </button>
          )}
          {error && review && (
            <button type="button" className="page-link" disabled={busy || review.offline} onClick={review.reload}>
              重新读取题目
            </button>
          )}
        </div>
      )}
      {busy && (
        <div className="learning-feedback" data-tone="info" role="status">
          <b>
            <LoaderCircle size={14} className="spin" aria-hidden="true" />
            正在判题
          </b>
          {question.kind === 'short' && <p>问答题由 AI 按评分要点批改，通常需要一些时间。</p>}
        </div>
      )}
      {error && (
        <p role="alert" className="learning-field-error">
          {error} 如需重新生成判题请求，请先点“重新作答”。
        </p>
      )}
      {result && (
        <AttemptFeedback result={result} question={question} reset={reset} />
      )}
      <Explain result={result} question={question} id={explainId} />
    </article>
  );
}

function AttemptFeedback({
  result,
  question,
  reset,
}: {
  result: Attempt;
  question: Question;
  reset?: () => void;
}) {
  return (
    <section className="learning-feedback" data-tone={result.passed ? 'success' : 'danger'} aria-label="判题结果">
      <b>
        {result.passed ? <CircleCheck aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
        {result.score} / 100 · {result.passed ? '已掌握' : '加入错题本'}
      </b>
      <p>{result.feedback}</p>
      {(result.questionRevision || 1) !== (question.revision || 1) && (
        <p className="field-help">
          此结果属于第{result.questionRevision || 1}版题目，当前为第{question.revision || 1}
          版；历史分数保留，重新作答使用新版。
        </p>
      )}
      {(reset || result.method === 'ai') && (
        <div className="learning-feedback-actions">
          {reset && (
            <button type="button" className="page-link" onClick={reset}>
              重新作答
            </button>
          )}
          {result.method === 'ai' && <small>AI 按评分要点批改，80 分起视为掌握；请结合解析核对。</small>}
        </div>
      )}
    </section>
  );
}

export function ReviewFeedback({ entry }: { entry: Reviewed }) {
  const { question, result } = entry;
  const explanation = useId();
  const choice = lastChoice(result);
  const answer = choice === null
    ? lastText(result)
    : `${LETTERS[choice]}. ${result.question?.options?.[choice] ?? question.options?.[choice] ?? ''}`;
  return (
    <div className="learning-review-feedback">
      <h3 className="learning-q-prompt">{rich(question.prompt)}</h3>
      <p className="learning-review-answer">你的回答 · {answer}</p>
      <AttemptFeedback result={result} question={question} />
      <Explain result={result} question={question} id={explanation} />
    </div>
  );
}
