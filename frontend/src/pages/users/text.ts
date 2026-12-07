// The fork's own strings: kept out of the shared translation bundle so upstream merges
// of internal/web/translation never conflict with them.
const EN = {
  title: 'Users',
  total: 'Total',
  activeCount: 'Active',
  invitedCount: 'Invited',
  active: 'Active',
  invited: 'Invited',
  invite: 'Invite user',
  editUser: 'Edit user',
  cancelInviteAction: 'Cancel invitation',
  name: 'Name',
  namePlaceholder: 'e.g. Anna',
  role: 'Role',
  owner: 'Creator',
  admin: 'Administrator',
  manager: 'Manager',
  adminHint: 'Works with the panel and manages users.',
  managerHint: 'Works with the panel and VPN clients.',
  you: 'You',
  until: (date: string) => `until ${date}`,
  expires: 'Expires',
  createLink: 'Create link',
  link: 'Invitation link',
  linkHint: (name: string) =>
    `Send it to ${name}. The link can be used once and expires in an hour.`,
  deleteUser: (name: string) => `Delete user «${name}»?`,
  deleteUserHint: 'Their passkey stops working at once.',
  cancelInvite: (name: string) => `Cancel the invitation for «${name}»?`,
  cancelInviteHint: 'The link will stop working.',
  roleChanged: 'Role changed',
  deleted: 'Deleted',
  forbidden: 'Only the creator and administrators can manage users.',
};

const RU: typeof EN = {
  title: 'Пользователи',
  total: 'Всего',
  activeCount: 'Активны',
  invitedCount: 'Приглашены',
  active: 'Активен',
  invited: 'Приглашён',
  invite: 'Пригласить пользователя',
  editUser: 'Изменить пользователя',
  cancelInviteAction: 'Отменить приглашение',
  name: 'Имя',
  namePlaceholder: 'Например, Анна',
  role: 'Роль',
  owner: 'Создатель',
  admin: 'Администратор',
  manager: 'Менеджер',
  adminHint: 'Работает с панелью и управляет пользователями.',
  managerHint: 'Работает с панелью и VPN-клиентами.',
  you: 'Вы',
  until: (date: string) => `до ${date}`,
  expires: 'Срок действия',
  createLink: 'Создать ссылку',
  link: 'Ссылка-приглашение',
  linkHint: (name: string) =>
    `Отправьте её пользователю ${name}. Ссылка одноразовая и действует один час.`,
  deleteUser: (name: string) => `Удалить пользователя «${name}»?`,
  deleteUserHint: 'Его ключ доступа сразу перестанет работать.',
  cancelInvite: (name: string) => `Отменить приглашение для «${name}»?`,
  cancelInviteHint: 'Ссылка перестанет работать.',
  roleChanged: 'Роль изменена',
  deleted: 'Удалено',
  forbidden: 'Управлять пользователями могут только создатель и администраторы.',
};

export type UsersText = typeof EN;

export function usersText(language?: string): UsersText {
  return language?.toLowerCase().startsWith('ru') ? RU : EN;
}

export function canManageUsers(): boolean {
  return window.X_UI_PASSKEY_ROLE === 'owner' || window.X_UI_PASSKEY_ROLE === 'admin';
}
