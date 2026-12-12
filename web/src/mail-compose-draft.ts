import {
  createMailArchive,
  entryVersion,
  type MailArchive,
  type MailEntry,
} from './mail-archive.ts';

export type ComposeDraft = {
  id: string;
  to: string;
  subject: string;
  text: string;
  conversationId: string;
  taskId?: string;
  pendingAssist?: { instruction: string; to: string; subject: string; text: string };
  instruction?: string;
  sendUnknown?: boolean;
};

export type ReplySource = {
  uid: number;
  mailbox: string;
  uidValidity: string | null;
  messageId?: string | null;
  to: string;
  subject: string;
  text: string;
};

type Account = { provider: string; address: string; createdAt: string; updatedAt: string };
const present = (value: unknown) => typeof value === 'string' && !!value.trim();

// Never use a legacy owner alias. Only the digest of this tuple reaches the archive.
export function composeIdentity(
  server: string,
  owner: string,
  account: Account,
  reply: ReplySource | null,
) {
  const fields = [
    server,
    owner,
    account.provider,
    account.address,
    account.createdAt,
    account.updatedAt,
  ];
  if (!fields.every(present)) return null;
  if (!reply) return JSON.stringify([...fields, 'new']);
  const { mailbox, uidValidity, uid, messageId, to, subject, text } = reply;
  if (
    !Number.isSafeInteger(uid) ||
    uid < 1 ||
    ![mailbox, uidValidity, messageId, to].every(present)
  )
    return null;
  return JSON.stringify([
    ...fields,
    'reply',
    mailbox,
    uidValidity,
    uid,
    messageId,
    to,
    subject,
    text,
  ]);
}

const encoder = new TextEncoder();
async function archiveName(identity: string) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(identity));
  return (
    'compose-v2:' +
    Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('')
  );
}

// Reuse the browser mail archive and its sign-out cleanup. A non-exportable local
// key prevents writing plaintext fields. This does not isolate code on the same origin.
type Sealed = { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
async function unseal(sealed: Sealed, scope: string): Promise<ComposeDraft> {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: sealed.iv, additionalData: encoder.encode(scope) },
    sealed.key,
    sealed.data,
  );
  const draft = JSON.parse(new TextDecoder().decode(plain));
  if (
    !draft ||
    ![draft.id, draft.conversationId].every(present) ||
    ![draft.to, draft.subject, draft.text].every((value) => typeof value === 'string') ||
    (draft.instruction !== undefined && typeof draft.instruction !== 'string') ||
    (draft.taskId !== undefined && !present(draft.taskId)) ||
    (draft.pendingAssist !== undefined &&
      (!draft.taskId ||
        !present(draft.pendingAssist?.instruction) ||
        !['to', 'subject', 'text'].every(
          (field) => typeof draft.pendingAssist[field] === 'string',
        ))) ||
    (draft.sendUnknown !== undefined && typeof draft.sendUnknown !== 'boolean')
  )
    throw new Error('无法核对本地邮件草稿。');
  return draft;
}

// Serialize across page remounts, including a close immediately followed by reopen.
const pending = new Map<string, Promise<void>>();
function ordered(identity: string | null, action: () => Promise<void>) {
  if (!identity) return action();
  const done = (pending.get(identity) ?? Promise.resolve()).then(action);
  pending.set(identity, done);
  return done.finally(() => {
    if (pending.get(identity) === done) pending.delete(identity);
  });
}

let epoch = 0;
if (typeof window !== 'undefined')
  window.addEventListener('astral:account-reset', () => {
    epoch++;
  });

export type DraftConflict = { version: string | null; saved?: ComposeDraft };
export class MailDraftSlot {
  private readonly born = epoch;
  private archive?: MailArchive;
  private scope = '';
  private loading?: Promise<void>;
  private current?: ComposeDraft;
  private key?: CryptoKey;
  private version: string | null = null;
  conflict?: DraftConflict;

  private readonly identity: string | null;
  private readonly open: typeof createMailArchive;

  constructor(identity: string | null, open: typeof createMailArchive = createMailArchive) {
    this.identity = identity;
    this.open = open;
  }

  get temporary() {
    return !this.archive;
  }

  async read() {
    this.loading ??= ordered(this.identity, async () => {
      if (!this.identity || this.born !== epoch) return;
      try {
        this.scope = await archiveName(this.identity);
        this.archive = this.open(this.scope);
        const record = (await this.archive?.load())?.draft;
        this.version = entryVersion(record);
        if (record) {
          const sealed = record.value as Sealed;
          this.current = await unseal(sealed, this.scope);
          this.key = sealed.key;
        }
      } catch {
        // Never replace an unreadable saved draft with a new empty editor.
        this.archive = undefined;
      }
    });
    await this.loading;
    return this.born === epoch ? this.current : undefined;
  }

  private async compare(previous?: MailEntry) {
    const saved = previous ? await unseal(previous.value as Sealed, this.scope) : undefined;
    this.conflict = { version: entryVersion(previous), saved };
  }

  // Never accept a third version that the user has not compared yet.
  async resolveConflict(shown: DraftConflict, choice: 'mine' | 'other') {
    if (this.conflict !== shown || this.born !== epoch || !this.archive) return;
    if (choice === 'mine') {
      if (!shown.saved || shown.saved.sendUnknown || shown.saved.pendingAssist || !this.current)
        return;
      this.version = shown.version;
      this.conflict = undefined;
      await this.save(this.current);
      return;
    }
    const record = (await this.archive.load()).draft;
    if (this.born !== epoch || this.conflict !== shown) return;
    if (entryVersion(record) !== shown.version) return this.compare(record);
    this.version = shown.version;
    this.current = shown.saved;
    this.key = undefined;
    this.conflict = undefined;
  }

  // A receipt can arrive after another editor has started an entirely new draft.
  clearSent(id: string) {
    if (this.current?.id !== id || !this.current.sendUnknown) return;
    this.current = undefined;
    return ordered(this.identity, async () => {
      if (!this.archive || this.born !== epoch) return;
      try {
        const result = await this.archive.replace('draft', this.version);
        if (result.applied) this.version = null;
        else this.loading = undefined; // Reopen the newer version instead of clearing it.
      } catch {
        this.archive = undefined;
      }
    });
  }

  // The editor is mounted only after read() completes. Publish the in-memory
  // snapshot immediately, and skip writes superseded while waiting for storage.
  save(draft: ComposeDraft | undefined) {
    this.current = draft;
    return ordered(this.identity, async () => {
      if (!this.archive || this.born !== epoch || this.current !== draft || this.conflict) return;
      try {
        if (!draft) {
          const result = await this.archive.replace('draft', this.version);
          if (result.applied) this.version = null;
          else await this.compare(result.previous);
          return;
        }
        const key = (this.key ??= await crypto.subtle.generateKey(
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        ));
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const data = await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: encoder.encode(this.scope) },
          key,
          encoder.encode(JSON.stringify(draft)),
        );
        if (this.born !== epoch || this.current !== draft) return;
        const version = crypto.randomUUID();
        const result = await this.archive.replace('draft', this.version, {
          version,
          at: Date.now(),
          value: { key, iv, data },
        });
        if (result.applied) this.version = version;
        else await this.compare(result.previous);
      } catch {
        this.archive = undefined;
      }
    });
  }
}
