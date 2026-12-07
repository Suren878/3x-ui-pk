import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Card,
  Col,
  ConfigProvider,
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
  Tooltip,
  Typography,
  message,
} from 'antd';
import type { TableColumnsType } from 'antd';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  CrownOutlined,
  DeleteOutlined,
  PlusOutlined,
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

const ACCOUNTS_KEY = ['passkeys', 'accounts'] as const;
const JSON_HEADERS = { headers: { 'Content-Type': 'application/json' } };
const panelHome = `${window.X_UI_BASE_PATH || '/'}panel/`;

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

  const roleLabel = useCallback((role: Role) => text[role], [text]);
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

  const roleMut = useMutation({
    mutationFn: ({ account, role }: { account: Account; role: AssignableRole }) =>
      postPasskeys(`accounts/${encodeURIComponent(account.id)}/role`, { role }),
    onSuccess: async (_res, { account }) => {
      if (account.current) {
        window.location.replace(panelHome);
        return;
      }
      messageApi.success(text.roleChanged);
      await refresh();
    },
    onError: () => messageApi.error(t('somethingWentWrong')),
  });
  const changingRole = (account: Account) =>
    roleMut.isPending && roleMut.variables?.account.id === account.id
      ? roleMut.variables.role
      : undefined;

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

  const summary = useMemo(() => {
    const active = accounts.filter((a) => a.status === 'active').length;
    return { total: accounts.length, active, invited: accounts.length - active };
  }, [accounts]);

  const statusTag = (row: Account) =>
    row.status === 'active' ? (
      <Tag color="success" icon={<CheckCircleOutlined aria-hidden />} style={{ margin: 0 }}>
        {text.active}
      </Tag>
    ) : (
      <Space size={8} wrap>
        <Tag color="warning" icon={<ClockCircleOutlined aria-hidden />} style={{ margin: 0 }}>
          {text.invited}
        </Tag>
        {row.expiresAt && (
          <Typography.Text type="secondary">
            {text.until(formatExpiry(row.expiresAt))}
          </Typography.Text>
        )}
      </Space>
    );

  const roleControl = (row: Account) =>
    row.role === 'owner' ? (
      <Tag color="gold" icon={<CrownOutlined aria-hidden />} style={{ margin: 0 }}>
        {roleLabel(row.role)}
      </Tag>
    ) : (
      <Select<AssignableRole>
        aria-label={`${text.role}: ${row.name}`}
        size="small"
        value={changingRole(row) ?? row.role}
        options={roleOptions}
        style={{ width: 160 }}
        popupMatchSelectWidth={false}
        loading={changingRole(row) !== undefined}
        disabled={changingRole(row) !== undefined}
        onChange={(next) => roleMut.mutate({ account: row, role: next })}
      />
    );

  const columns: TableColumnsType<Account> = [
    {
      title: '',
      key: 'actions',
      width: isMobile ? 40 : 56,
      render: (_v, row) =>
        row.role === 'owner' ? null : (
          <Tooltip title={t('delete')}>
            <Button
              aria-label={`${t('delete')}: ${row.name}`}
              size="small"
              type="text"
              danger
              style={{ fontSize: 16 }}
              icon={<DeleteOutlined aria-hidden />}
              onClick={() => onDelete(row)}
            />
          </Tooltip>
        ),
    },
    {
      title: text.name,
      dataIndex: 'name',
      key: 'name',
      render: (name: string, row) => (
        <>
          <Space size={8} wrap>
            <span className="users-name">{name}</span>
            {row.current && (
              <Tag color="processing" bordered={false} style={{ margin: 0 }}>
                {text.you}
              </Tag>
            )}
          </Space>
          {isMobile && (
            <div className="users-status-inline">
              <Space size={8} wrap>
                {roleControl(row)}
                {statusTag(row)}
              </Space>
            </div>
          )}
        </>
      ),
    },
    // On a phone the role and status move under the name, so the table needs no sideways scroll.
    ...(isMobile
      ? []
      : [
          {
            title: text.role,
            key: 'role',
            width: 200,
            render: (_v: unknown, row: Account) => roleControl(row),
          },
          {
            title: t('status'),
            key: 'status',
            width: 240,
            render: (_v: unknown, row: Account) => statusTag(row),
          },
        ]),
  ];

  const pageClass = useMemo(() => {
    const classes = ['users-page'];
    if (isDark) classes.push('is-dark');
    if (isUltra) classes.push('is-ultra');
    return classes.join(' ');
  }, [isDark, isUltra]);

  const inviteNameValid = inviteName.trim() !== '';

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
                      size="small"
                      hoverable
                      title={
                        <div className="users-toolbar">
                          <Button
                            aria-label={text.invite}
                            type="primary"
                            icon={<PlusOutlined aria-hidden />}
                            onClick={openInvite}
                          >
                            {!isMobile && text.invite}
                          </Button>
                        </div>
                      }
                    >
                      <Table<Account>
                        dataSource={accounts}
                        columns={columns}
                        rowKey="id"
                        size="small"
                        pagination={false}
                        scroll={isMobile ? undefined : { x: 'max-content' }}
                        locale={{
                          emptyText: (
                            <div className="card-empty">
                              <TeamOutlined aria-hidden style={{ fontSize: 32, marginBottom: 8 }} />
                              <div>{t('noData')}</div>
                            </div>
                          ),
                        }}
                      />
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
                  disabled={!inviteNameValid}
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
      </Layout>
    </ConfigProvider>
  );
}
