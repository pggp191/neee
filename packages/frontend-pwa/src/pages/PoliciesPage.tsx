import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  App as AntdApp,
  Button,
  Card,
  Form,
  Input,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { ContactPolicyRecord, PolicyType } from '@gwen/shared';
import { API_BASE, authHeaders } from '../api.js';
import { StacyConnectCard } from '../components/StacyConnectCard.js';

const { Text } = Typography;

const POLICY_OPTIONS: { value: PolicyType; label: string }[] = [
  { value: 'HITL_APPROVAL', label: 'HITL_APPROVAL' },
  { value: 'AUTO_REPLY', label: 'AUTO_REPLY' },
  { value: 'INSTANT_ALERT', label: 'INSTANT_ALERT' },
  { value: 'IGNORED', label: 'IGNORED' },
];

export function PoliciesPage() {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<{
    phoneNumber: string;
    contactName: string;
    policyType: PolicyType;
    notes?: string;
    allowedTopics?: string;
  }>();
  const [rows, setRows] = useState<ContactPolicyRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/policies?limit=100&offset=0`, {
        headers: authHeaders(),
      });
      const data = (await res.json()) as { items?: ContactPolicyRecord[]; error?: string };
      if (res.status === 403) throw new Error('Policies are admin-only. Menu hiding is not authorization.');
      if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Could not load policies');
      setRows(data.items ?? []);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Could not load policies');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (values: {
    phoneNumber: string;
    contactName: string;
    policyType: PolicyType;
    notes?: string;
    allowedTopics?: string;
  }) => {
    setSaving(true);
    try {
      const allowedTopics = (values.allowedTopics ?? '')
        .split(',')
        .map((topic) => topic.trim())
        .filter(Boolean);
      const res = await fetch(`${API_BASE}/api/policies`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          phoneNumber: values.phoneNumber.trim(),
          contactName: values.contactName.trim(),
          policyType: values.policyType,
          notes: values.notes?.trim() || undefined,
          allowedTopics,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Save failed');
      message.success('Policy saved. This is not a WhatsApp send.');
      form.resetFields();
      form.setFieldsValue({ policyType: 'HITL_APPROVAL' });
      await load();
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    const res = await fetch(`${API_BASE}/api/policies/${encodeURIComponent(id)}/delete`, {
      method: 'POST',
      headers: authHeaders(),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      message.error(typeof data.error === 'string' ? data.error : 'Delete failed');
      return;
    }
    message.success('Policy removed. Unknown numbers go back to HITL or drop.');
    await load();
  };

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <StacyConnectCard />
      <Card title="Contact policies (Stacy W3)">
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 16 }}
        message="Create a contact id (E.164) before AUTO_REPLY is even possible."
        description="Unknown numbers never AUTO_REPLY. Writing AUTO_REPLY here is an explicit admin allowlist, not a trust-score promotion. Financial questions stay HITL at any policy. A missing row is HITL or drop. This form does not send WhatsApp."
      />
      <Form
        form={form}
        layout="vertical"
        initialValues={{ policyType: 'HITL_APPROVAL' }}
        onFinish={(values) => void save(values)}
      >
        <Space wrap style={{ width: '100%' }} align="start">
          <Form.Item
            label="Phone (E.164)"
            name="phoneNumber"
            rules={[{ required: true, message: 'E.164 phone is required' }]}
          >
            <Input placeholder="+9198…" style={{ width: 200 }} />
          </Form.Item>
          <Form.Item label="Name" name="contactName" rules={[{ required: true, message: 'Name is required' }]}>
            <Input style={{ width: 220 }} />
          </Form.Item>
          <Form.Item label="Policy" name="policyType" rules={[{ required: true }]}>
            <Select options={POLICY_OPTIONS} style={{ width: 180 }} />
          </Form.Item>
        </Space>
        <Form.Item
          extra="Comma-separated. Required for AUTO_REPLY. Never a balance / statement topic."
          label="Allowed topics"
          name="allowedTopics"
        >
          <Input placeholder="delivery_status, catalogue" />
        </Form.Item>
        <Form.Item label="Notes" name="notes">
          <Input />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={saving}>
          Save contact id
        </Button>
      </Form>
      <Table
        style={{ marginTop: 24 }}
        size="small"
        loading={loading}
        rowKey="id"
        dataSource={rows}
        pagination={false}
        columns={[
          { title: 'Phone', dataIndex: 'phoneNumber', width: 160 },
          { title: 'Name', dataIndex: 'contactName', ellipsis: true },
          {
            title: 'Policy',
            dataIndex: 'policyType',
            width: 160,
            render: (value: PolicyType) => <Tag>{value}</Tag>,
          },
          {
            title: 'Topics',
            dataIndex: 'allowedTopics',
            render: (topics: string[]) => (topics.length ? topics.join(', ') : '—'),
          },
          {
            title: '',
            key: 'actions',
            width: 160,
            render: (_, record) => (
              <Space>
                <Button
                  size="small"
                  onClick={() =>
                    form.setFieldsValue({
                      phoneNumber: record.phoneNumber,
                      contactName: record.contactName,
                      policyType: record.policyType,
                      notes: record.notes ?? '',
                      allowedTopics: record.allowedTopics.join(', '),
                    })
                  }
                >
                  Edit
                </Button>
                <Popconfirm
                  title="Delete this policy?"
                  description="The number becomes unknown again (HITL or drop). Not a WhatsApp send."
                  onConfirm={() => void remove(record.id)}
                >
                  <Button size="small" danger>
                    Delete
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      {rows.length === 0 && !loading ? <Text type="secondary">No policies yet. Seed rows appear after db:seed.</Text> : null}
    </Card>
    </Space>
  );
}
