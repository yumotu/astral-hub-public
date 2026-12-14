import { GraduationCap, LoaderCircle, Sparkles } from 'lucide-react';
import { Inline } from './controls';
import { LEVELS } from './catalog';
import type { LearningState } from './useLearningState';

export function LessonForm({ form }: { form: LearningState['form'] }) {
  const {
    topic, setTopic, level, setLevel, choiceCount, setChoiceCount, shortCount, setShortCount,
    formOpen, busy, maximum, levelLabel, levelName, countErrorId, total, validCounts, generate,
  } = form;
  const generating = busy === 'generate';
  return (
    <form
      id="learning-create"
      hidden={!formOpen}
      className="page-card learning-card learning-card-sectioned learning-form"
      noValidate
      aria-labelledby="learning-form-title"
      onSubmit={(e) => {
        e.preventDefault();
        void generate();
      }}
    >
      <div className="page-card-head">
        <h2 id="learning-form-title">
          <Sparkles size={16} aria-hidden="true" />
          生成新的讲解
        </h2>
        <small>讲解与练习 · 在后台生成</small>
      </div>
      <div className="learning-form-body">
        <label className="learning-field">
          <span>想学习的知识点</span>
          <textarea
            aria-label="想学习的知识点"
            className="standard-input"
            rows={2}
            maxLength={2000}
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="例如：Python装饰器、哈希表冲突处理、英语虚拟语气"
            required
            minLength={2}
          />
        </label>
        <div className="learning-form-row">
          <div className="learning-field learning-field-level">
            <span id={levelLabel}>程度</span>
            <div className="learning-seg" role="radiogroup" aria-labelledby={levelLabel}>
              {LEVELS.map(([value, text]) => (
                <label key={value}>
                  <input
                    type="radio"
                    name={levelName}
                    value={value}
                    checked={level === value}
                    onChange={() => setLevel(value)}
                  />
                  <span>{text}</span>
                </label>
              ))}
            </div>
          </div>
          <label className="learning-field">
            <span>选择题数量</span>
            <input
              aria-label="选择题数量"
              className="standard-input"
              type="number"
              inputMode="numeric"
              min={0}
              max={maximum}
              step={1}
              required
              aria-invalid={!validCounts}
              aria-describedby={validCounts ? undefined : countErrorId}
              value={choiceCount}
              onChange={(e) => setChoiceCount(e.target.value)}
            />
          </label>
          <label className="learning-field">
            <span>问答题数量</span>
            <input
              aria-label="问答题数量"
              className="standard-input"
              type="number"
              inputMode="numeric"
              min={0}
              max={maximum}
              step={1}
              required
              aria-invalid={!validCounts}
              aria-describedby={validCounts ? undefined : countErrorId}
              value={shortCount}
              onChange={(e) => setShortCount(e.target.value)}
            />
          </label>
        </div>
        <p className="learning-note">
          共 <b className="learning-num">{Number.isFinite(total) ? total : '—'}</b> 题，上限{' '}
          <b className="learning-num">{maximum}</b>{' '}
          题。两类题可任意分配；先生成完整讲解，再每批最多 8 题准备练习，离开页面后继续生成。
        </p>
        {!validCounts && (
          <p className="learning-field-error" id={countErrorId}>
            题量总数需要在 1 到 {maximum} 之间，两类题都不能是负数。
          </p>
        )}
        <div className="learning-form-actions">
          <button
            type="submit"
            className="primary"
            disabled={!!busy || topic.trim().length < 2 || !validCounts}
          >
            {busy ? (
              <LoaderCircle size={16} className="spin" aria-hidden="true" />
            ) : (
              <GraduationCap size={16} aria-hidden="true" />
            )}
            {generating ? '正在准备讲解和题目' : '生成讲解与练习'}
          </button>
        </div>
        {generating && (
          <Inline tone="info" title={`正在生成「${topic.trim()}」`} text="讲解和题目在后台准备，完成后会自动打开。" />
        )}
      </div>
    </form>
  );
}
