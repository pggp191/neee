import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Popover, Slider, Space, Switch, Tag, Typography } from 'antd';
import { ColumnWidthOutlined } from '@ant-design/icons';
import {
  LOW_CONFIDENCE,
  OVERLAY_LABEL,
  confidenceColor,
  confidencePercent,
  type OverlayBox,
  type OverlayField,
} from '../utils/ocr_boxes.js';

const { Text } = Typography;

type BoundingBoxOverlayProps = {
  src: string;
  alt: string;
  boxes: OverlayBox[];
  activeField: OverlayField | null;
  onSelectField: (field: OverlayField) => void;
};

function boxStyle(
  box: OverlayBox,
  natural: { width: number; height: number },
  content: { width: number; height: number; offsetX: number; offsetY: number },
): { left: number; top: number; width: number; height: number } {
  const scaleX = content.width / Math.max(natural.width, 1);
  const scaleY = content.height / Math.max(natural.height, 1);
  const inner =
    box.unit === 'ratio'
      ? {
          left: box.x * content.width,
          top: box.y * content.height,
          width: box.width * content.width,
          height: box.height * content.height,
        }
      : {
          left: Math.min(Math.max(box.x, 0), natural.width) * scaleX,
          top: Math.min(Math.max(box.y, 0), natural.height) * scaleY,
          width: Math.min(box.width, natural.width) * scaleX,
          height: Math.min(box.height, natural.height) * scaleY,
        };
  return {
    left: inner.left + content.offsetX,
    top: inner.top + content.offsetY,
    width: inner.width,
    height: inner.height,
  };
}

function InspectionCard({ box }: { box: OverlayBox }) {
  const pct = confidencePercent(box.confidence);
  return (
    <div style={{ maxWidth: 240 }}>
      <Text strong>{OVERLAY_LABEL[box.field]}</Text>
      <div>
        <Text type="secondary">Extracted: </Text>
        <Text>{box.value && box.value.length > 0 ? box.value : '—'}</Text>
      </div>
      <div>
        <Text type="secondary">Confidence: </Text>
        <Text>{pct ?? 'not reported'}</Text>
      </div>
      <Text type="secondary" style={{ fontSize: 12 }}>
        Display only. Totals on the form are Ben&apos;s stored figure.
      </Text>
    </div>
  );
}

export function BoundingBoxOverlay({
  src,
  alt,
  boxes,
  activeField,
  onSelectField,
}: BoundingBoxOverlayProps) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [natural, setNatural] = useState({ width: 1, height: 1 });
  const [content, setContent] = useState({ width: 1, height: 1, offsetX: 0, offsetY: 0 });
  const [zoom, setZoom] = useState(100);
  const [showBoxes, setShowBoxes] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [lowOnly, setLowOnly] = useState(false);
  const [hovered, setHovered] = useState<OverlayField | null>(null);

  const measure = () => {
    const img = imgRef.current;
    if (!img) return;
    const nw = img.naturalWidth || 1;
    const nh = img.naturalHeight || 1;
    const cw = img.clientWidth || 1;
    const ch = img.clientHeight || 1;
    const scale = Math.min(cw / nw, ch / nh);
    const width = nw * scale;
    const height = nh * scale;
    setNatural({ width: nw, height: nh });
    setContent({
      width,
      height,
      offsetX: (cw - width) / 2,
      offsetY: (ch - height) / 2,
    });
  };

  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [src, boxes.length, zoom]);

  const visible = boxes.filter((box) => {
    if (!lowOnly) return true;
    return typeof box.confidence === 'number' && box.confidence < LOW_CONFIDENCE;
  });

  return (
    <div>
      <Space wrap style={{ marginBottom: 8 }} size="middle">
        <Button size="small" icon={<ColumnWidthOutlined />} onClick={() => setZoom(100)}>
          Fit width
        </Button>
        <span>
          <Text type="secondary">Zoom {zoom}%</Text>
          <Slider
            min={50}
            max={300}
            step={25}
            value={zoom}
            onChange={(value) => setZoom(Array.isArray(value) ? value[0] : value)}
            style={{ width: 140, margin: 0 }}
            tooltip={{ formatter: (value) => `${value}%` }}
          />
        </span>
        <Switch checked={showBoxes} onChange={setShowBoxes} checkedChildren="Boxes" unCheckedChildren="Boxes" />
        <Switch checked={showLabels} onChange={setShowLabels} checkedChildren="Labels" unCheckedChildren="Labels" />
        <Switch
          checked={lowOnly}
          onChange={setLowOnly}
          checkedChildren="Low <80%"
          unCheckedChildren="All conf."
        />
      </Space>

      <div style={{ overflow: 'auto', maxHeight: '70vh', border: '1px solid var(--ant-color-border, #f0f0f0)' }}>
        <div style={{ width: `${zoom}%`, minWidth: '100%', position: 'relative', lineHeight: 0 }}>
          <img
            ref={imgRef}
            src={src}
            alt={alt}
            onLoad={measure}
            style={{ width: '100%', height: 'auto', display: 'block' }}
          />
          {showBoxes
            ? visible.map((box) => {
                const geom = boxStyle(box, natural, content);
                const color = confidenceColor(box.confidence);
                const active = activeField === box.field || hovered === box.field;
                return (
                  <Popover
                    key={box.field}
                    content={<InspectionCard box={box} />}
                    trigger="hover"
                    mouseEnterDelay={0.15}
                  >
                    <button
                      type="button"
                      aria-label={`Focus ${OVERLAY_LABEL[box.field]} field`}
                      onClick={() => onSelectField(box.field)}
                      onMouseEnter={() => setHovered(box.field)}
                      onMouseLeave={() => setHovered(null)}
                      onFocus={() => setHovered(box.field)}
                      onBlur={() => setHovered(null)}
                      style={{
                        position: 'absolute',
                        left: geom.left,
                        top: geom.top,
                        width: Math.max(geom.width, 8),
                        height: Math.max(geom.height, 8),
                        margin: 0,
                        padding: 0,
                        border: `${active ? 3 : 2}px solid ${color}`,
                        background: active ? `${color}33` : `${color}22`,
                        boxShadow: active ? `0 0 0 2px ${color}` : undefined,
                        cursor: 'pointer',
                        borderRadius: 2,
                      }}
                    >
                      {showLabels ? (
                        <span
                          style={{
                            position: 'absolute',
                            left: 0,
                            top: -18,
                            fontSize: 11,
                            lineHeight: '16px',
                            padding: '0 4px',
                            background: color,
                            color: '#fff',
                            whiteSpace: 'nowrap',
                            pointerEvents: 'none',
                          }}
                        >
                          {OVERLAY_LABEL[box.field]}
                          {confidencePercent(box.confidence)
                            ? ` ${confidencePercent(box.confidence)}`
                            : ''}
                        </span>
                      ) : null}
                    </button>
                  </Popover>
                );
              })
            : null}
        </div>
      </div>
      {boxes.length === 0 ? (
        <Alert
          type="info"
          showIcon
          style={{ marginTop: 12 }}
          message="No Stark bounding boxes on this extract"
          description="Boxes appear when extracted_data carries coordinates ([ymin,xmin,ymax,xmax], 0–1 / 0–100 / 0–1000, or pixels). PDF/xlsx intakes have no invented zones. Totals still come from Ben."
        />
      ) : (
        <div style={{ marginTop: 8 }}>
          {visible.map((box) => (
            <Tag
              key={box.field}
              color={activeField === box.field || hovered === box.field ? 'blue' : 'default'}
              style={{ cursor: 'pointer', marginBottom: 4 }}
              onClick={() => onSelectField(box.field)}
              onMouseEnter={() => setHovered(box.field)}
              onMouseLeave={() => setHovered(null)}
            >
              {OVERLAY_LABEL[box.field]}
              {confidencePercent(box.confidence) ? ` ${confidencePercent(box.confidence)}` : ''}
            </Tag>
          ))}
          <Text type="secondary" style={{ display: 'block', marginTop: 4 }}>
            Green ≥85%, cyan 75–84%, orange &lt;75%. Click a box to focus the matching form field.
          </Text>
        </div>
      )}
    </div>
  );
}
