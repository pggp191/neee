import { useState } from 'react';
import { Alert, Button, Card, Form, Input, Typography, message } from 'antd';
import { API_BASE, setSessionToken } from '../api.js';

const { Text } = Typography;

type LoginCardProps = {
  onLoggedIn: () => void;
};

export function LoginCard({ onLoggedIn }: LoginCardProps) {
  const [submitting, setSubmitting] = useState(false);

  const handleFinish = async (values: { email: string; password: string }) => {
    setSubmitting(true);
    try {
      const res = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: values.email.trim().toLowerCase(),
          password: values.password,
        }),
      });
      const data = (await res.json()) as { token?: string; error?: unknown };
      if (!res.ok || !data.token) {
        throw new Error(typeof data.error === 'string' ? data.error : 'Invalid email or password');
      }
      setSessionToken(data.token);
      message.success('Signed in');
      onLoggedIn();
    } catch (err) {
      const unreachable =
        err instanceof TypeError && /failed to fetch|networkerror|load failed/i.test(err.message);
      message.error(
        unreachable
          ? 'Cannot reach the Gwen API. Fastify is not running — Docker Compose only starts Postgres and Redis. Run pnpm --filter @gwen/backend dev'
          : err instanceof Error
            ? err.message
            : 'Sign-in failed',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card title="Gwen Control" style={{ maxWidth: 400, margin: '80px auto' }}>
      <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
        Sign in with the seeded admin or clerk. A Telegram Edit-in-PWA link still attaches a session
        without this form.
      </Text>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="After sign-in, Link Telegram with @userinfobot Id (from.id), not your mobile number."
      />
      <Form layout="vertical" onFinish={(values) => void handleFinish(values)} autoComplete="on">
        <Form.Item
          label="Email"
          name="email"
          rules={[
            { required: true, message: 'Email is required' },
            { type: 'email', message: 'Enter a valid email' },
          ]}
        >
          <Input autoComplete="username" />
        </Form.Item>
        <Form.Item
          label="Password"
          name="password"
          rules={[{ required: true, message: 'Password is required' }]}
        >
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" block loading={submitting}>
          Sign in
        </Button>
      </Form>
    </Card>
  );
}
