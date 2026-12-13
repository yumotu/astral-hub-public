// Open PA actions through the same profile button available to keyboard and touch users.
export const paProfile = (root) =>
  root.getByRole('button', { name: '星屿，查看活动', exact: true });
export async function openPaTool(root, name) {
  await paProfile(root).click();
  await root
    .getByRole('dialog', { name: '活动', exact: true })
    .getByRole('button', { name, exact: true })
    .click();
}
export async function openPaSettings(root) {
  await openPaTool(root, '设置');
  const dialog = root.getByRole('dialog', { name: '设置', exact: true });
  await dialog.locator('summary').filter({ hasText: '星屿发送偏好' }).click();
  await dialog.getByRole('group', { name: '发送偏好' }).waitFor();
}
