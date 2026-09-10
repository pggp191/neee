import { Alert, List, Typography } from 'antd';
import type { LibraryAskResult, LibraryChunkHit } from '@gwen/shared';

const { Paragraph, Text } = Typography;

export function LibraryCitations({ result }: { result: LibraryAskResult }) {
  return (
    <div data-testid="library-citations">
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 12 }}
        message="Opinion from an ingested book. Not a vault fact."
        description="Figures are untrusted. They never become invoice totals, Tally vouchers, or WhatsApp AUTO_REPLY."
      />
      <Paragraph style={{ whiteSpace: 'pre-wrap' }}>{result.answer}</Paragraph>
      <List
        size="small"
        header={<Text type="secondary">Book passages</Text>}
        dataSource={result.hits}
        renderItem={(hit: LibraryChunkHit) => (
          <List.Item>
            <Text>
              {hit.title} pp. {hit.pageStart}–{hit.pageEnd} (cosine {hit.cosine.toFixed(2)})
            </Text>
          </List.Item>
        )}
      />
      {result.research ? (
        <Paragraph type="secondary" style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>
          Live quote (Tom, untrusted): {result.research.wrapped.slice(0, 800)}
        </Paragraph>
      ) : null}
    </div>
  );
}
