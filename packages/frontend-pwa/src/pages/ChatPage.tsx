import { useState } from 'react';
import { Alert, App as AntdApp, Button, Card, Form, Input, Space, Tag, Typography } from 'antd';
import { formatInr, type ChatMessage, type ChatResponse } from '@gwen/shared';
import { API_BASE, authHeaders, sessionRole } from '../api.js';
import { LibraryCitations } from '../components/LibraryCitations.js';

const { Paragraph, Text } = Typography;
const { TextArea } = Input;

export function ChatPage() {
  const { message } = AntdApp.useApp();
  const isAdmin = sessionRole() === 'admin';
  const [form] = Form.useForm<{ query: string; companyId?: string; stateCode?: string }>();
  const [history, setHistory] = useState<ChatMessage[]>([]);
  const [last, setLast] = useState<ChatResponse | null>(null);
  const [busy, setBusy] = useState(false);

  const send = async (values: { query: string; companyId?: string; stateCode?: string }) => {
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        query: values.query,
        history,
      };
      const companyId = values.companyId?.trim();
      const stateCode = values.stateCode?.trim();
      if (companyId) body.companyId = companyId;
      if (stateCode) body.stateCode = stateCode;
      const res = await fetch(`${API_BASE}/api/chat`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as ChatResponse & { error?: string };
      if (!res.ok) {
        throw new Error(typeof data.error === 'string' ? data.error : `Chat failed (${res.status})`);
      }
      setLast(data);
      setHistory((prev) =>
        [
          ...prev,
          { role: 'user' as const, content: values.query },
          { role: 'assistant' as const, content: data.answer },
        ].slice(-20),
      );
      form.setFieldValue('query', '');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Chat failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Chat (Gwen W5)">
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="One specialist at a time. Money still comes from Ben."
        description="Pass 1 is TypeScript. Grey, Jarvis, and Library (Bookworm) are admin-only. This is not a WhatsApp send and not a Tally post. Clerks may only ask invoice status of their own rows. Library answers are cited opinions."
      />
      {history.length > 0 ? (
        <Space direction="vertical" style={{ width: '100%', marginBottom: 16 }}>
          {history.map((item, index) => (
            <div key={`${item.role}-${index}`}>
              <Text type="secondary">{item.role === 'user' ? 'You' : 'Gwen'}</Text>
              <Paragraph style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}>{item.content}</Paragraph>
            </div>
          ))}
        </Space>
      ) : null}
      {last ? (
        <Space wrap style={{ marginBottom: 16 }}>
          <Tag>{last.specialist}</Tag>
          <Tag>hops {last.hopsUsed}</Tag>
          {last.escalated ? <Tag color="orange">escalated</Tag> : null}
          {last.hopLimitReached ? <Tag color="red">hop limit</Tag> : null}
          {last.progress?.map((event, index) => (
            <Tag key={`${event.hopIndex}-${event.agent}-${event.status}-${index}`}>
              hop {event.hopIndex} {event.agent} {event.status}
            </Tag>
          ))}
          {last.vault?.kind === 'APPROVED_TOTALS' && last.vault.rows[0] ? (
            <Tag color="blue">
              approved {formatInr(Number((last.vault.rows[0] as { totalAmount?: number }).totalAmount ?? 0))}
            </Tag>
          ) : null}
        </Space>
      ) : null}
      {last?.library ? <LibraryCitations result={last.library} /> : null}
      <Form form={form} layout="vertical" onFinish={(values) => void send(values)}>
        <Form.Item
          extra="Ask a vault question, paste an https URL, or (admin) a library / analytical / reconcile request."
          label="Query"
          name="query"
          rules={[{ required: true, message: 'Query is required' }]}
        >
          <TextArea rows={3} />
        </Form.Item>
        {isAdmin ? (
          <Space>
            <Form.Item extra="Tally company, not a tenant." label="Company (optional)" name="companyId">
              <Input placeholder="DEFAULT" />
            </Form.Item>
            <Form.Item extra="GSTIN state digits." label="State code (optional)" name="stateCode">
              <Input placeholder="27" maxLength={2} />
            </Form.Item>
          </Space>
        ) : null}
        <Button type="primary" htmlType="submit" loading={busy}>
          Send
        </Button>
      </Form>
    </Card>
  );
}
