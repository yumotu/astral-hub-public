export const maxActiveItems = 500;
export const agendaCapacity = {
  code: 'AGENDA_CAPACITY',
  error: `每个账号最多保留 ${maxActiveItems} 条未归档事项。`,
};

export function isAgendaCapacityError(cause) {
  // Existing servers only return the message. Do not treat any other 409 as a definite non-write.
  return cause?.status === 409 && (cause.code === agendaCapacity.code ||
    (!cause.code && cause.message === agendaCapacity.error));
}
