// Follow the same drawer entry that a PA user can reach without a touch screen.
export async function openAgendaGroup(page) {
  const pa = page.locator('.pa-conversation');
  await pa.getByRole('button', { name: '打开对话资料', exact: true }).click();
  const drawer = pa.getByRole('dialog', { name: '对话资料' });
  await drawer.locator('summary').filter({ hasText: '日程' }).click();
  await drawer.getByText('账号近期安排', { exact: true }).waitFor();
  return drawer;
}

export async function agendaTrigger(page) {
  const drawer = await openAgendaGroup(page);
  return drawer.getByRole('button', { name: '打开日程与待办', exact: true });
}
