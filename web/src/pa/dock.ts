import { createElement as h } from 'react';
import { PaComposer } from '../PaComposer';
import { actions, button, notice } from './ui';
import type { Workspace } from './workspace';

export function PaDock({ workspace }: { workspace: Workspace }) {
  const {
    view,
    records,
    mode,
    drafts,
    reading,
    follow,
    updates,
    available,
    composing,
    submissions,
    rooms,
    navigation,
    preferences,
    source,
  } = workspace;
  const { sourceFeedback } = source;
  const { openSheet, switchBlocked, setContinuing } = navigation;
  const { selected, native, service, refreshCatalogue: retryCatalogue } = rooms;
  const { sendChoice } = preferences;
  const { readOnly, sendDisabled, send, isAuthorization, explainModel } = submissions;
  const {
    error,
    targetWarning,
    missing,
    files,
    draft,
    busy,
    voice,
    saved,
    composer,
    canAttach,
    setDraft,
    selectFiles,
    removeFile,
    forgetMissingFiles,
    releaseConversationReservation,
  } = composing;

  return h(
    'footer',
    { className: 'pa-dock' },
    view === 'home' && sourceFeedback,
    records.firstUnavailable &&
      (records.failed
        ? notice('对话记录暂时读不到，草稿已保留。', button('重试读取对话', records.load))
        : notice('正在读取对话记录…')),
    error && notice(error),
    mode === 'delegate' && targetWarning && notice(targetWarning + '，请在偏好设置中核对。'),
    !readOnly &&
      missing > 0 &&
      notice(
        '附件未保留，请重新选择 ' + missing + ' 个文件。',
        button(
          files.length ? '只用已选附件' : draft.trim() ? '仅保留正文' : '放弃附件',
          forgetMissingFiles,
        ),
      ),
    mode === 'conversation' &&
      !selected &&
      !!drafts.pendingConversation &&
      !busy &&
      notice(
        '新对话创建结果待核对。再次发送将复用原编号。',
        button('放弃原编号', releaseConversationReservation),
      ),
    isAuthorization && !!files.length && notice('授权指令不能附带文件。'),
    voice.error && notice(voice.error),
    voice.status === 'starting' && notice('等待语音服务。识别文字会加入草稿。'),
    voice.status === 'stopping' && notice('正在等待识别结果。'),
    busy && notice('正在' + busy + '…'),
    native &&
      updates.offline &&
      notice('回复暂未同步。', button('重新核对回复', updates.reconnect)),
    explainModel &&
      (service === 'offline' || service === 'unconfigured') &&
      notice(
        service === 'offline'
          ? '星屿暂时不可用。草稿会保留。'
          : '尚未配置模型，仍可查看已有对话和资料。',
        actions(
          button('重新检查', retryCatalogue, { className: 'pa-check-service' }),
          button('查看已有对话', () => openSheet('conversations')),
          button('查看资料', () => openSheet('resources')),
        ),
      ),
    reading.back || follow.controls,
    readOnly
      ? h(
          'div',
          { className: 'pa-continue-bar' },
          h('small', null, saved || missing ? '旧草稿已保留' : '旧对话 · 只读'),
          button('在星屿继续', () => setContinuing(true), {
            className: 'pa-continue-main',
            disabled: !!switchBlocked,
          }),
        )
      : h(PaComposer, {
          editor: composer,
          mode: sendChoice,
          draft,
          files,
          missing,
          readOnly: !!busy,
          allowPicker:
            sendChoice !== 'planning' && available && canAttach && !busy && files.length < 5,
          allowMic: available && !busy,
          voice: voice.status,
          disabled: sendDisabled,
          onSubmit: send,
          onChange: setDraft,
          onSelect: selectFiles,
          onRemove: removeFile,
          onVoice: voice.activate,
        }),
  );
}
