import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Card,
  Col,
  ConfigProvider,
  Dropdown,
  Form,
  Input,
  Layout,
  Modal,
  Result,
  Row,
  Select,
  Space,
  Spin,
  Statistic,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import type { MenuProps, TableColumnType } from 'antd';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  CrownOutlined,
  DeleteOutlined,
  EditOutlined,
  MoreOutlined,
  PlusOutlined,
  SearchOutlined,
  TeamOutlined,
  UserAddOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { HttpError, httpRequest } from '@/api/http-init';
import { useTheme } from '@/hooks/useTheme';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import AppSidebar from '@/layouts/AppSidebar';
import { ClipboardManager } from '@/utils';
import { setMessageInstance } from '@/utils/messageBus';
import { usersText } from './text';
import './UsersPage.css';

type Role = 'owner' | 'admin' | 'manager';
type AssignableRole = Exclude<Role, 'owner'>;

interface Account {
  id: string;
  name: string;
  role: Role;
  status: 'active' | 'pending';
  current?: boolean;
  expiresAt?: string;
}

type RowAction = 'edit' | 'delete';

const ACCOUNTS_KEY = ['passkeys', 'accounts'] as const;
const JSON_HEADERS = { headers: { 'Content-Type': 'application/json' } };
const panelHome = `${window.X_UI_BASE_PATH || '/'}panel/`;
const ROLE_COLORS: Record<Role, string> = { owner: 'gold', admin: 'purple', manager: 'green' };
const ROLE_ORDER: Record<Role, number> = { owner: 0, admin: 1, manager: 2 };

async function fetchAccounts(): Promise<Account[]> {
  const res = await httpRequest('GET', '/passkeys/accounts');
  return Array.isArray(res.data) ? (res.data as Account[]) : [];
}

function postPasskeys(path: string, body: unknown) {
  return httpRequest('POST', `/passkeys/${path}`, body, JSON_HEADERS);
}

export default function UsersPage() {
  const { t, i18n } = useTranslation();
  const text = usersText(i18n.language);
  const uid = useId();
  const { isDark, isUltra, antdThemeConfig } = useTheme();
  const { isMobile } = useMediaQuery();
  const [modal, modalContextHolder] = Modal.useModal();
  const [messageApi, messageContextHolder] = message.useMessage();
  useEffect(() => {
    setMessageInstance(messageApi);
  }, [messageApi]);

  // The layout titles pages from PANEL_ROUTES and runs its effect after this one.
  useEffect(() => {
    const host = window.location.hostname;
    queueMicrotask(() => {
      document.title = host ? `${host} - ${text.title}` : text.title;
    });
  }, [text.title]);

  const queryClient = useQueryClient();
  const accountsQuery = useQuery({
    queryKey: ACCOUNTS_KEY,
    queryFn: fetchAccounts,
    refetchInterval: 15_000,
    retry: (count, error) => !(error instanceof HttpError && error.status === 403) && count < 2,
  });
  const accounts = useMemo(
    () =>
      [...(accountsQuery.data ?? [])].sort(
        (a, b) => Number(b.role === 'owner') - Number(a.role === 'owner'),
      ),
    [accountsQuery.data],
  );
  const fetched = accountsQuery.data !== undefined || accountsQuery.isError;
  const forbidden = accountsQuery.error instanceof HttpError && accountsQuery.error.status === 403;

  const [searchKey, setSearchKey] = useState('');
  const visibleAccounts = useMemo(() => {
    const query = searchKey.trim().toLowerCase();
    return query ? accounts.filter((a) => a.name.toLowerCase().includes(query)) : accounts;
  }, [accounts, searchKey]);

  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY }),
    [queryClient],
  );

  const formatExpiry = useMemo(() => {
    const dateTime = new Intl.DateTimeFormat(i18n.language, {
      dateStyle: 'short',
      timeStyle: 'short',
    });
    const time = new Intl.DateTimeFormat(i18n.language, { timeStyle: 'short' });
    return (iso: string) => {
      const date = new Date(iso);
      const today = date.toDateString() === new Date().toDateString();
      return (today ? time : dateTime).format(date);
    };
  }, [i18n.language]);

  const roleOptions = useMemo(
    () => (['manager', 'admin'] as const).map((role) => ({ value: role, label: text[role] })),
    [text],
  );

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<AssignableRole>('manager');
  const [invited, setInvited] = useState<{ name: string; url: string } | null>(null);

  const openInvite = useCallback(() => {
    setInviteName('');
    setInviteRole('manager');
    setInvited(null);
    setInviteOpen(true);
  }, []);

  const inviteMut = useMutation({
    mutationFn: (body: { name: string; role: AssignableRole }) => postPasskeys('invites', body),
    onSuccess: (res, body) => {
      const url = (res.data as { url?: string } | undefined)?.url ?? '';
      setInvited({ name: body.name, url });
      void refresh();
    },
    onError: () => messageApi.error(t('somethingWentWrong')),
  });

  const confirmInvite = useCallback(() => {
    const name = inviteName.trim();
    if (!name || inviteMut.isPending) return;
    inviteMut.mutate({ name, role: inviteRole });
  }, [inviteName, inviteRole, inviteMut]);

  const copyLink = useCallback(async () => {
    if (!invited) return;
    const ok = await ClipboardManager.copyText(invited.url);
    if (ok) messageApi.success(t('copySuccess'));
    else messageApi.error(t('copyFail'));
  }, [invited, messageApi, t]);

  const [editing, setEditing] = useState<Account | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState<Role>('manager');

  const saveMut = useMutation({
    mutationFn: async ({ account, name, role }: { account: Account; name: string; role: Role }) => {
      const path = `accounts/${encodeURIComponent(account.id)}`;
      if (name !== account.name) await postPasskeys(`${path}/name`, { name });
      if (role !== account.role) await postPasskeys(`${path}/role`, { role });
    },
    onSuccess: async (_res, { account, role }) => {
      // A user who changes their own role may lose this page, so they go back to the panel.
      if (account.current && role !== account.role) {
        window.location.replace(panelHome);
        return;
      }
      setEditing(null);
      messageApi.success(text.saved);
      await refresh();
    },
    onError: () => {
      messageApi.error(t('somethingWentWrong'));
      void refresh();
    },
  });

  const saveEdit = useCallback(() => {
    const name = editName.trim();
    if (!editing || !name || saveMut.isPending) return;
    if (name === editing.name && editRole === editing.role) {
      setEditing(null);
      return;
    }
    saveMut.mutate({ account: editing, name, role: editRole });
  }, [editing, editName, editRole, saveMut]);

  const onDelete = useCallback(
    (account: Account) => {
      const pending = account.status === 'pending';
      modal.confirm({
        title: pending ? text.cancelInvite(account.name) : text.deleteUser(account.name),
        content: pending ? text.cancelInviteHint : text.deleteUserHint,
        okText: t('delete'),
        okType: 'danger',
        cancelText: t('cancel'),
        onOk: async () => {
          try {
            await postPasskeys(`accounts/${encodeURIComponent(account.id)}/delete`, {});
          } catch {
            messageApi.error(t('somethingWentWrong'));
            return;
          }
          if (account.current) {
            window.location.replace(panelHome);
            return;
          }
          messageApi.success(text.deleted);
          await refresh();
        },
      });
    },
    [modal, text, t, messageApi, refresh],
  );

  // The owner's account is off limits to administrators; the owner may only rename it.
  const canEdit = (account: Account) => account.role !== 'owner' || !!account.current;
  const canDelete = (account: Account) => account.role !== 'owner';

  const onRowAction = useCallback(
    (key: RowAction, account: Account) => {
      if (key === 'delete') {
        if (account.role !== 'owner') onDelete(account);
        return;
      }
      if (account.role === 'owner' && !account.current) return;
      setEditName(account.name);
      setEditRole(account.role);
      setEditing(account);
    },
    [onDelete],
  );

  const rowMenu = (account: Account, withEdit: boolean): MenuProps => ({
    items: [
      ...(withEdit && canEdit(account)
        ? [{ key: 'edit', icon: <EditOutlined aria-hidden />, label: t('edit') }]
        : []),
      ...(!canDelete(account)
        ? []
        : account.status === 'pending'
          ? [
              {
                key: 'delete',
                icon: <CloseCircleOutlined aria-hidden />,
                danger: true,
                label: text.cancelInviteAction,
              },
            ]
          : [
              {
                key: 'delete',
                icon: <DeleteOutlined aria-hidden />,
                danger: true,
                label: t('delete'),
              },
            ]),
    ],
    onClick: ({ key }) => onRowAction(key as RowAction, account),
  });

  const summary = useMemo(() => {
    const active = accounts.filter((a) => a.status === 'active').length;
    return { total: accounts.length, active, invited: accounts.length - active };
  }, [accounts]);

  const roleTag = (row: Account) => (
    <Tag
      color={ROLE_COLORS[row.role]}
      icon={row.role === 'owner' ? <CrownOutlined aria-hidden /> : undefined}
    >
      {text[row.role]}
    </Tag>
  );

  const statusTag = (row: Account) =>
    row.status === 'active' ? (
      <Tag color="success" icon={<CheckCircleOutlined aria-hidden />}>
        {text.active}
      </Tag>
    ) : (
      <Tag color="warning" icon={<ClockCircleOutlined aria-hidden />}>
        {text.invited}
      </Tag>
    );

  const expiry = (row: Account) =>
    row.expiresAt ? (
      <Typography.Text type="secondary" className="users-expiry">
        {text.until(formatExpiry(row.expiresAt))}
      </Typography.Text>
    ) : null;

  const nameCell = (row: Account) => <span className="users-name">{row.name}</span>;

  const columns: TableColumnType<Account>[] = [
    {
      title: t('pages.inbounds.operate'),
      key: 'action',
      align: 'center',
      width: 70,
      render: (_v, row) => (
        <div className="users-action-buttons">
          <Button
            type="text"
            size="small"
            style={{ fontSize: 16 }}
            icon={<EditOutlined aria-hidden />}
            aria-label={`${t('edit')}: ${row.name}`}
            disabled={!canEdit(row)}
            onClick={() => onRowAction('edit', row)}
          />
          <Dropdown trigger={['click']} menu={rowMenu(row, false)} disabled={!canDelete(row)}>
            <Button
              type="text"
              size="small"
              style={{ fontSize: 16 }}
              icon={<MoreOutlined aria-hidden />}
              aria-label={`${t('more')}: ${row.name}`}
              disabled={!canDelete(row)}
            />
          </Dropdown>
        </div>
      ),
    },
    {
      title: text.name,
      dataIndex: 'name',
      key: 'name',
      align: 'center',
      width: 220,
      sorter: (a, b) => a.name.localeCompare(b.name),
      render: (_v, row) => nameCell(row),
    },
    {
      title: text.role,
      dataIndex: 'role',
      key: 'role',
      align: 'center',
      width: 170,
      sorter: (a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role],
      render: (_v, row) => roleTag(row),
    },
    {
      title: t('status'),
      key: 'status',
      align: 'center',
      width: 150,
      sorter: (a, b) => Number(a.status === 'pending') - Number(b.status === 'pending'),
      render: (_v, row) => statusTag(row),
    },
    {
      title: text.expires,
      key: 'expires',
      align: 'center',
      width: 170,
      render: (_v, row) =>
        row.expiresAt ? (
          <Tag color="orange">{formatExpiry(row.expiresAt)}</Tag>
        ) : (
          <Tag color="purple">∞</Tag>
        ),
    },
  ];
  const tableScrollX = columns.reduce(
    (sum, c) => sum + (typeof c.width === 'number' ? c.width : 0),
    0,
  );

  const pageClass = useMemo(() => {
    const classes = ['users-page'];
    if (isDark) classes.push('is-dark');
    if (isUltra) classes.push('is-ultra');
    return classes.join(' ');
  }, [isDark, isUltra]);

  const emptyState = (
    <div className="card-empty">
      <TeamOutlined aria-hidden style={{ fontSize: 32, marginBottom: 8 }} />
      <div>{t('noData')}</div>
    </div>
  );

  return (
    <ConfigProvider theme={antdThemeConfig}>
      {messageContextHolder}
      {modalContextHolder}
      <Layout className={pageClass}>
        <AppSidebar />
        <Layout className="content-shell">
          <Layout.Content id="content-layout" className="content-area">
            <Spin
              aria-live="off"
              spinning={!fetched}
              delay={200}
              description={t('loading')}
              size="large"
            >
              {!fetched ? (
                <div className="loading-spacer" />
              ) : forbidden ? (
                <Result status="403" title="403" subTitle={text.forbidden} />
              ) : accountsQuery.isError ? (
                <Result
                  status="error"
                  title={t('somethingWentWrong')}
                  extra={
                    <Button
                      type="primary"
                      loading={accountsQuery.isFetching}
                      onClick={() => accountsQuery.refetch()}
                    >
                      {t('refresh')}
                    </Button>
                  }
                />
              ) : (
                <Row gutter={[isMobile ? 8 : 16, isMobile ? 8 : 12]}>
                  <Col span={24}>
                    <Card size="small" hoverable className="summary-card">
                      <Row gutter={[16, 12]}>
                        <Col xs={8}>
                          <Statistic
                            title={text.total}
                            value={String(summary.total)}
                            prefix={<TeamOutlined aria-hidden />}
                          />
                        </Col>
                        <Col xs={8}>
                          <Statistic
                            title={text.activeCount}
                            value={String(summary.active)}
                            prefix={
                              <CheckCircleOutlined
                                aria-hidden
                                style={{ color: 'var(--ant-color-success)' }}
                              />
                            }
                          />
                        </Col>
                        <Col xs={8}>
                          <Statistic
                            title={text.invitedCount}
                            value={String(summary.invited)}
                            prefix={
                              <ClockCircleOutlined
                                aria-hidden
                                style={{ color: 'var(--ant-color-warning)' }}
                              />
                            }
                          />
                        </Col>
                      </Row>
                    </Card>
                  </Col>

                  <Col span={24}>
                    <Card
                      hoverable
                      title={
                        <Space>
                          <Button
                            type="primary"
                            icon={<PlusOutlined aria-hidden />}
                            aria-label={text.invite}
                            onClick={openInvite}
                          >
                            {!isMobile && text.invite}
                          </Button>
                          <Input
                            value={searchKey}
                            onChange={(e) => setSearchKey(e.target.value)}
                            placeholder={t('search')}
                            allowClear
                            prefix={<SearchOutlined aria-hidden />}
                            style={{ maxWidth: isMobile ? 160 : 200 }}
                            aria-label={t('search')}
                          />
                        </Space>
                      }
                    >
                      {isMobile ? (
                        <div className="users-cards">
                          {visibleAccounts.length === 0
                            ? emptyState
                            : visibleAccounts.map((row) => (
                                <div key={row.id} className="users-card">
                                  <div className="users-card-head">
                                    {nameCell(row)}
                                    {canEdit(row) && (
                                      <Dropdown
                                        trigger={['click']}
                                        placement="bottomRight"
                                        menu={rowMenu(row, true)}
                                      >
                                        <Button
                                          type="text"
                                          size="small"
                                          className="users-row-trigger"
                                          icon={<MoreOutlined aria-hidden />}
                                          aria-label={`${t('more')}: ${row.name}`}
                                        />
                                      </Dropdown>
                                    )}
                                  </div>
                                  <div className="users-card-tags">
                                    {roleTag(row)}
                                    {statusTag(row)}
                                    {expiry(row)}
                                  </div>
                                </div>
                              ))}
                        </div>
                      ) : (
                        <Table<Account>
                          dataSource={visibleAccounts}
                          columns={columns}
                          rowKey="id"
                          size="small"
                          pagination={false}
                          scroll={{ x: tableScrollX }}
                          style={{ marginTop: 10 }}
                          locale={{ emptyText: emptyState }}
                        />
                      )}
                    </Card>
                  </Col>
                </Row>
              )}
            </Spin>
          </Layout.Content>
        </Layout>

        <Modal
          open={inviteOpen}
          title={
            <Space size={8}>
              <UserAddOutlined aria-hidden />
              {invited ? text.link : text.invite}
            </Space>
          }
          onCancel={() => setInviteOpen(false)}
          destroyOnHidden
          footer={
            invited ? (
              <Button type="primary" onClick={() => setInviteOpen(false)}>
                {t('done')}
              </Button>
            ) : (
              <Space>
                <Button onClick={() => setInviteOpen(false)}>{t('cancel')}</Button>
                <Button
                  type="primary"
                  loading={inviteMut.isPending}
                  disabled={inviteName.trim() === ''}
                  onClick={confirmInvite}
                >
                  {text.createLink}
                </Button>
              </Space>
            )
          }
        >
          {invited ? (
            <div className="users-invite-result">
              <Space.Compact style={{ width: '100%' }}>
                <Input
                  readOnly
                  value={invited.url}
                  aria-label={text.link}
                  onFocus={(e) => e.target.select()}
                />
                <Button type="primary" icon={<CopyOutlined aria-hidden />} onClick={copyLink}>
                  {t('copy')}
                </Button>
              </Space.Compact>
              <Typography.Paragraph type="secondary" style={{ margin: '10px 0 0' }}>
                {text.linkHint(invited.name)}
              </Typography.Paragraph>
            </div>
          ) : (
            <Form layout="vertical" onFinish={confirmInvite}>
              <Form.Item label={text.name} htmlFor={`${uid}-name`}>
                <Input
                  id={`${uid}-name`}
                  value={inviteName}
                  maxLength={100}
                  autoComplete="off"
                  placeholder={text.namePlaceholder}
                  onChange={(e) => setInviteName(e.target.value)}
                  onPressEnter={confirmInvite}
                  autoFocus
                />
              </Form.Item>
              <Form.Item
                label={text.role}
                htmlFor={`${uid}-role`}
                extra={inviteRole === 'admin' ? text.adminHint : text.managerHint}
                style={{ marginBottom: 0 }}
              >
                <Select<AssignableRole>
                  id={`${uid}-role`}
                  value={inviteRole}
                  options={roleOptions}
                  onChange={setInviteRole}
                />
              </Form.Item>
            </Form>
          )}
        </Modal>

        <Modal
          open={editing !== null}
          title={
            <Space size={8}>
              <EditOutlined aria-hidden />
              {text.editUser}
            </Space>
          }
          okText={t('save')}
          cancelText={t('cancel')}
          okButtonProps={{ disabled: editName.trim() === '' }}
          confirmLoading={saveMut.isPending}
          onOk={saveEdit}
          onCancel={() => setEditing(null)}
          destroyOnHidden
        >
          {editing && (
            <Form layout="vertical">
              <Form.Item label={text.name} htmlFor={`${uid}-edit-name`}>
                <Input
                  id={`${uid}-edit-name`}
                  value={editName}
                  maxLength={100}
                  autoComplete="off"
                  onChange={(e) => setEditName(e.target.value)}
                  onPressEnter={saveEdit}
                  autoFocus
                />
              </Form.Item>
              {editing.role === 'owner' ? (
                <Form.Item label={text.role} style={{ marginBottom: 0 }}>
                  {roleTag(editing)}
                </Form.Item>
              ) : (
                <Form.Item
                  label={text.role}
                  htmlFor={`${uid}-edit-role`}
                  extra={editRole === 'admin' ? text.adminHint : text.managerHint}
                  style={{ marginBottom: 0 }}
                >
                  <Select<AssignableRole>
                    id={`${uid}-edit-role`}
                    value={editRole === 'admin' ? 'admin' : 'manager'}
                    options={roleOptions}
                    onChange={setEditRole}
                  />
                </Form.Item>
              )}
            </Form>
          )}
        </Modal>
      </Layout>
    </ConfigProvider>
  );
}
