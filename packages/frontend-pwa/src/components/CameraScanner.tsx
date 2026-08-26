import { useRef, useState, type ChangeEvent } from 'react';
import { Button, Card, Progress, Space, Typography, message } from 'antd';
import { CameraOutlined } from '@ant-design/icons';
import { API_BASE, authHeaders } from '../api.js';

const { Title, Text } = Typography;

interface CameraScannerProps {
  onUploadSuccess: (intakeJobId: string) => void;
}

export function CameraScanner({ onUploadSuccess }: CameraScannerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [percent, setPercent] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const handleFileCapture = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(file));
    setUploading(true);
    setPercent(0);

    const formData = new FormData();
    formData.append('document', file);
    formData.append('source', 'pwa');

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/api/invoices/upload`);
    const headers = authHeaders();
    Object.entries(headers).forEach(([key, value]) => xhr.setRequestHeader(key, value));

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable) {
        setPercent(Math.round((evt.loaded / evt.total) * 100));
      }
    };

    xhr.onload = () => {
      setUploading(false);
      try {
        const data = JSON.parse(xhr.responseText) as { intakeJobId?: string; error?: string };
        if (xhr.status < 200 || xhr.status >= 300) {
          throw new Error(data.error || 'Failed to upload document');
        }
        message.success('Receipt queued. Stark OCR runs on the server — it will appear as pending.');
        onUploadSuccess(data.intakeJobId ?? '');
      } catch (err) {
        message.error(err instanceof Error ? err.message : 'Upload failed');
      }
    };

    xhr.onerror = () => {
      setUploading(false);
      message.error('Upload failed. Is the Fastify API running on 127.0.0.1:3000?');
    };

    xhr.send(formData);
  };

  return (
    <Card style={{ maxWidth: 500, margin: '0 auto', textAlign: 'center' }}>
      <Title level={4}>Scan Receipt or Bill</Title>
      <Text type="secondary">
        Capture the original photo. The server normalises a copy for Stark and never overwrites this
        file.
      </Text>

      <div style={{ margin: '24px 0' }}>
        {previewUrl ? (
          <img
            src={previewUrl}
            alt="Receipt preview"
            style={{ width: '100%', maxHeight: 300, objectFit: 'contain', borderRadius: 8 }}
          />
        ) : (
          <div
            style={{
              height: 180,
              background: '#f5f5f5',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 8,
              border: '2px dashed #d9d9d9',
            }}
          >
            <CameraOutlined style={{ fontSize: 48, color: '#bfbfbf' }} aria-hidden />
          </div>
        )}
      </div>

      {uploading ? <Progress percent={percent} status="active" /> : null}

      <input
        type="file"
        accept="image/*"
        capture="environment"
        ref={fileInputRef}
        style={{ display: 'none' }}
        onChange={handleFileCapture}
      />

      <Space direction="vertical" style={{ width: '100%' }}>
        <Button
          type="primary"
          icon={<CameraOutlined />}
          size="large"
          block
          loading={uploading}
          onClick={() => fileInputRef.current?.click()}
        >
          {uploading ? 'Uploading…' : 'Take Photo with Camera'}
        </Button>
      </Space>
    </Card>
  );
}
