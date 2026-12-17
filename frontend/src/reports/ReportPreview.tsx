import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import {
  placeSummaryText,
  type SummaryTextMetrics,
} from './summary-metrics'
import type {
  ChristmasFigureKey,
  ReportPreviewAssetUrls,
  ReportPreviewData,
  ReportPreviewPagePlan,
} from './preview-types'
import './report-preview.css'

const PX_PER_PT = 96 / 72
const MAX_SCREEN_SCALE = 1.2
const MIN_SCREEN_SCALE = 0.2

const FRAME_LINES = [
  { inset: 3, width: 1.2, color: '#eab308' },
  { inset: 5.6, width: 0.35, color: '#1b4332' },
] as const

function pt(value: number): string {
  return `${value}pt`
}

function pageVariables(data: ReportPreviewData): CSSProperties {
  const { theme, metrics, header, page } = data

  return {
    width: pt(page.widthPt),
    height: pt(page.heightPt),
    '--rc-ink': theme.ink,
    '--rc-border': theme.border,
    '--rc-muted': theme.muted,
    '--rc-white': theme.white,
    '--rc-photo-fill': theme.photoFill,
    '--rc-photo-line': theme.photoLine,
    '--rc-navy': theme.navy,
    '--rc-green': theme.green,
    '--rc-dark-green': theme.darkGreen,
    '--rc-pale-green': theme.paleGreen,
    '--rc-cream': theme.cream,
    '--rc-gold': theme.gold,
    '--rc-red': theme.red,
    '--rc-logo-w': pt(header.logoWidthPt),
    '--rc-photo-w': pt(header.photoWidthPt),
    '--rc-column-gap': pt(header.columnGapPt),
    '--rc-table-size': pt(metrics.tableSize),
    '--rc-section-gap': pt(metrics.sectionGap),
  } as CSSProperties
}

function Logo({
  data,
  logoUrl,
}: {
  data: ReportPreviewData
  logoUrl: string | null
}) {
  const { header, metrics, theme, assets } = data
  const diameter = Math.max(24, Math.min(header.logoWidthPt, header.logoHeightPt) - 4)

  return (
    <div
      className="rc-logo-slot"
      style={{ width: pt(header.logoWidthPt), height: pt(header.logoHeightPt) }}
    >
      {logoUrl ? (
        <img
          className="rc-logo-image"
          src={logoUrl}
          alt=""
          style={{ maxWidth: pt(header.logoWidthPt), maxHeight: pt(header.logoHeightPt) }}
        />
      ) : (
        <div
          className="rc-logo-placeholder"
          style={{
            width: pt(diameter),
            height: pt(diameter),
            background: theme.cream,
            fontSize: pt(Math.max(5, metrics.metaSize - 1)),
          }}
        >
          {assets.logoPlaceholderLabel}
        </div>
      )}
    </div>
  )
}

function PhotoFrame({
  data,
  photoUrl,
  hatUrl,
}: {
  data: ReportPreviewData
  photoUrl: string | null
  hatUrl: string | null
}) {
  const { header, metrics, assets, template, photoHat } = data
  const christmas = template === 'christmas'

  return (
    <div
      className={`rc-photo-frame ${
        christmas ? 'rc-photo-frame--christmas' : 'rc-photo-frame--standard'
      }`}
      style={{ width: pt(header.photoWidthPt), height: pt(header.photoHeightPt) }}
    >
      {photoUrl ? (
        <img
          className="rc-photo-image"
          src={photoUrl}
          alt=""
          style={{ width: pt(header.photoWidthPt), height: pt(header.photoHeightPt) }}
        />
      ) : christmas ? (
        <div className="rc-photo-placeholder rc-photo-placeholder--christmas">
          <div className="rc-photo-silhouette" aria-hidden="true">
            <span className="rc-photo-silhouette-head" />
            <span className="rc-photo-silhouette-body" />
          </div>
          <span
            className="rc-photo-hint"
            style={{ fontSize: pt(Math.max(5.5, metrics.metaSize - 1.4)) }}
          >
            {assets.photoPlaceholderLabel}
          </span>
        </div>
      ) : (
        <div
          className="rc-photo-placeholder"
          style={{ fontSize: pt(Math.max(5.5, metrics.metaSize - 1)) }}
        >
          {assets.photoPlaceholderLabel}
        </div>
      )}

      {christmas ? <span className="rc-photo-sprig" aria-hidden="true" /> : null}

      {christmas && hatUrl && photoHat ? (
        <img
          className="rc-photo-hat"
          src={hatUrl}
          alt=""
          style={{
            left: pt(photoHat.xPt),
            top: pt(photoHat.yPt),
            width: pt(photoHat.widthPt),
            height: pt(photoHat.heightPt),
            transform: `rotate(${photoHat.rotationDeg}deg)`,
            transformOrigin: 'center',
          }}
        />
      ) : null}
    </div>
  )
}

function ChristmasHeader({
  data,
  assets,
}: {
  data: ReportPreviewData
  assets: ReportPreviewAssetUrls
}) {
  const { header, metrics } = data

  return (
    <div className="rc-header rc-header--christmas">
      <Logo data={data} logoUrl={assets.logo} />

      <div className="rc-center">
        {header.greeting ? (
          <div className="rc-greeting">
            <div
              className="rc-greeting-main"
              style={{ fontSize: pt(14), height: pt(17), lineHeight: pt(17) }}
            >
              {header.greeting[0]}
            </div>
            <div
              className="rc-greeting-sub"
              style={{
                fontSize: pt(11.2),
                height: pt(11.2),
                lineHeight: pt(11.2),
              }}
            >
              {header.greeting[1]}
            </div>
          </div>
        ) : null}

        <div
          className="rc-school-name"
          style={{ fontSize: pt(metrics.schoolNameSize), marginTop: pt(1) }}
        >
          {header.schoolName}
        </div>

        {header.address ? (
          <div
            className="rc-school-meta"
            style={{ fontSize: pt(metrics.metaSize), marginTop: pt(1) }}
          >
            {header.address}
          </div>
        ) : null}

        {header.contact ? (
          <div
            className="rc-school-meta"
            style={{
              fontSize: pt(Math.max(7, metrics.metaSize - 0.4)),
              marginTop: pt(1),
            }}
          >
            {header.contact}
          </div>
        ) : null}

        {header.plaqueTitle ? (
          <div
            className="rc-plaque rc-plaque--red rc-plaque--flourish"
            style={{
              height: pt(39),
              marginTop: pt(5.6),
              fontSize: pt(25.2),
            }}
          >
            {header.plaqueTitle}
          </div>
        ) : null}
      </div>

      <PhotoFrame
        data={data}
        photoUrl={assets.photo}
        hatUrl={assets.hat}
      />
    </div>
  )
}

function StandardHeader({
  data,
  assets,
}: {
  data: ReportPreviewData
  assets: ReportPreviewAssetUrls
}) {
  const { header, metrics } = data

  return (
    <div className="rc-header rc-header--standard">
      <div className="rc-brand">
        <Logo data={data} logoUrl={assets.logo} />
        <div
          className="rc-school-name"
          style={{
            fontSize: pt(metrics.schoolNameSize),
            marginTop: pt(2),
            color: data.theme.ink,
          }}
        >
          {header.schoolName}
        </div>
        {header.heading ? (
          <div
            className="rc-school-meta"
            style={{
              color: data.theme.muted,
              fontSize: pt(metrics.reportHeadingSize),
              marginTop: pt(1),
              fontWeight: 700,
            }}
          >
            {header.heading}
          </div>
        ) : null}
        {header.address ? (
          <div
            className="rc-school-meta"
            style={{
              color: data.theme.muted,
              fontSize: pt(metrics.metaSize),
              marginTop: pt(1),
            }}
          >
            {header.address}
          </div>
        ) : null}
        {header.contact ? (
          <div
            className="rc-school-meta"
            style={{
              color: data.theme.muted,
              fontSize: pt(Math.max(7, metrics.metaSize - 0.4)),
              marginTop: pt(1),
            }}
          >
            {header.contact}
          </div>
        ) : null}
      </div>

      <PhotoFrame data={data} photoUrl={assets.photo} hatUrl={null} />
    </div>
  )
}

function InfoSection({ data }: { data: ReportPreviewData }) {
  const { infoBlocks, metrics, theme, template } = data
  const christmas = template === 'christmas'

  return (
    <section
      className="rc-info"
      style={{
        minHeight: pt(metrics.pupilInfoMin),
        border: `1pt solid ${theme.gold}`,
      }}
    >
      {infoBlocks.map((block, blockIndex) => (
        <div
          className="rc-info-block"
          key={`block-${blockIndex}`}
          style={{
            borderLeft:
              blockIndex === 0
                ? undefined
                : `0.7pt solid ${theme.darkGreen}`,
          }}
        >
          {block.map((row, rowIndex) => (
            <div
              className={`rc-info-row ${
                row.emphasis ? 'rc-info-row--emphasis' : ''
              } ${!christmas ? 'rc-info-row--standard' : ''}`}
              key={`${blockIndex}-${rowIndex}`}
            >
              <div
                className="rc-info-label"
                style={{ fontSize: pt(metrics.pupilLabelSize) }}
              >
                {row.label}
              </div>
              <div
                className="rc-info-value"
                style={{
                  fontSize: pt(
                    row.emphasis
                      ? metrics.pupilNameSize
                      : metrics.pupilValueSize,
                  ),
                }}
              >
                {row.value}
              </div>
            </div>
          ))}
        </div>
      ))}
    </section>
  )
}

function ContinuationHeader({ data }: { data: ReportPreviewData }) {
  const nameSize = Math.min(data.metrics.schoolNameSize, 17.5)

  return (
    <div className="rc-continuation">
      <div
        className="rc-school-name"
        style={{
          fontSize: pt(nameSize),
        }}
      >
        {data.header.schoolName.toUpperCase()}
      </div>
      <div
        className="rc-continuation-tag"
        style={{ fontSize: pt(10), marginTop: pt(1) }}
      >
        WISE GRADE • REPORT CARD CONTINUED
      </div>
      <div className="rc-continuation-rule" />
    </div>
  )
}

function AcademicSection({
  data,
  rowIndices,
  continued,
}: {
  data: ReportPreviewData
  rowIndices: number[]
  continued: boolean
}) {
  const { academic, metrics, theme, template } = data
  const christmas = template === 'christmas'
  const layout = academic.layout
  const ratios = new Map(
    layout.columns.map((column) => [column.key, column.widthRatio]),
  )
  const gridTemplateColumns = academic.columns
    .map((column) => `${ratios.get(column.key) ?? column.widthRatio}fr`)
    .join(' ')
  const heading = continued
    ? 'ACADEMIC PERFORMANCE (CONTINUED)'
    : 'ACADEMIC PERFORMANCE'
  const rows = rowIndices
    .map((subjectIndex) => ({
      subjectIndex,
      row: academic.rows[subjectIndex],
    }))
    .filter((item) => item.row !== undefined)

  const title = christmas ? (
    <div
      className="rc-plaque rc-plaque--green"
      style={{
        marginLeft: pt(40),
        marginRight: pt(40),
        height: pt(metrics.academicTitleHeight + 3),
        marginBottom: pt(metrics.titleGap),
        fontSize: pt(metrics.sectionHeadingSize),
        letterSpacing: '0.05em',
      }}
    >
      {heading}
    </div>
  ) : (
    <div
      className="rc-section-title"
      style={{
        height: pt(metrics.academicTitleHeight),
        marginBottom: pt(metrics.titleGap),
        fontSize: pt(metrics.sectionHeadingSize),
        borderColor: theme.border,
      }}
    >
      {heading}
    </div>
  )

  const headerCell = (
    column: (typeof academic.columns)[number],
    columnIndex: number,
  ) => (
    <div
      className="rc-academic-cell"
      key={column.key}
      style={{
        textAlign: column.align,
        fontSize: pt(layout.headerSize || metrics.tableHeaderSize),
        lineHeight: pt(
          (layout.headerSize || metrics.tableHeaderSize) * 1.362 +
            layout.lineGap,
        ),
        padding: '1.5pt 2pt',
        borderLeft:
          columnIndex === 0 ? undefined : `0.5pt solid ${theme.darkGreen}`,
      }}
    >
      <div>{column.label}</div>
      {column.sublabel ? (
        <div className="rc-academic-sublabel" style={{ marginTop: pt(1) }}>
          {column.sublabel}
        </div>
      ) : null}
    </div>
  )

  const rowCell = (
    row: Record<string, string>,
    column: (typeof academic.columns)[number],
    columnIndex: number,
  ) => {
    const numeric = column.key !== 'subject' && column.key !== 'remark'

    return (
      <div
        className="rc-academic-row-cell"
        key={column.key}
        style={{
          textAlign: column.align,
          fontSize: pt(numeric ? layout.numericSize : layout.size),
          lineHeight: pt(
            (numeric ? layout.numericSize : layout.size) * 1.362 +
              layout.lineGap,
          ),
          padding: '0 2pt',
          whiteSpace: numeric ? 'nowrap' : 'normal',
          overflowWrap: numeric ? 'normal' : 'break-word',
          borderLeft:
            columnIndex === 0
              ? undefined
              : `0.55pt solid ${theme.darkGreen}`,
        }}
      >
        {row[column.key]}
      </div>
    )
  }

  return (
    <section>
      {title}

      {academic.note ? (
        <div
          className="rc-academic-note"
          style={{ fontSize: pt(metrics.metaSize) }}
        >
          {academic.note}
        </div>
      ) : null}

      <div
        className="rc-academic-head"
        style={{
          gridTemplateColumns,
          minHeight: layout.headerHeight > 0 ? pt(layout.headerHeight) : undefined,
          borderColor: theme.darkGreen,
        }}
      >
        {academic.columns.map((column, columnIndex) =>
          headerCell(column, columnIndex),
        )}
      </div>

      {rows.map(({ subjectIndex, row }) => (
        <div
          className="rc-academic-row"
          key={`subject-${subjectIndex}`}
          style={{
            gridTemplateColumns,
            background: subjectIndex % 2 === 0 ? theme.white : '#f4fbf5',
            borderColor: theme.darkGreen,
            fontSize: pt(layout.size),
            paddingTop: pt(layout.rowPadding),
            paddingBottom: pt(layout.rowPadding),
          }}
        >
          {academic.columns.map((column, columnIndex) =>
            rowCell(row!, column, columnIndex),
          )}
        </div>
      ))}
    </section>
  )
}

function measureSummaryValueMetrics(
  fontSizePt: number,
  text: string,
): SummaryTextMetrics | null {
  if (typeof document === 'undefined') {
    return null
  }

  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) {
    return null
  }

  const fontSizePx = fontSizePt * PX_PER_PT
  context.font = `700 ${fontSizePx}px "Report Noto Sans", "Noto Sans", "Segoe UI", sans-serif`
  const measured = context.measureText(text)

  if (
    !Number.isFinite(measured.actualBoundingBoxLeft) ||
    !Number.isFinite(measured.actualBoundingBoxRight) ||
    !Number.isFinite(measured.actualBoundingBoxAscent) ||
    !Number.isFinite(measured.actualBoundingBoxDescent)
  ) {
    return null
  }

  return {
    actualBoundingBoxLeft: measured.actualBoundingBoxLeft,
    actualBoundingBoxRight: measured.actualBoundingBoxRight,
    actualBoundingBoxAscent: measured.actualBoundingBoxAscent,
    actualBoundingBoxDescent: measured.actualBoundingBoxDescent,
    fontBoundingBoxAscent: measured.fontBoundingBoxAscent,
    fontBoundingBoxDescent: measured.fontBoundingBoxDescent,
  }
}

function SummaryValue({
  text,
  fontSize,
}: {
  text: string
  fontSize: number
}) {
  const valueRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<{ width: number; height: number } | null>(null)
  const [metrics, setMetrics] = useState<SummaryTextMetrics | null>(null)

  useEffect(() => {
    const element = valueRef.current
    if (!element) {
      return
    }

    const applyBox = (width: number, height: number) => {
      if (!Number.isFinite(width) || !Number.isFinite(height)) {
        return
      }

      setBox((current) =>
        current &&
        Math.abs(current.width - width) < 0.01 &&
        Math.abs(current.height - height) < 0.01
          ? current
          : { width, height },
      )
    }

    applyBox(element.clientWidth, element.clientHeight)

    if (typeof ResizeObserver === 'undefined') {
      const measure = () => applyBox(element.clientWidth, element.clientHeight)
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) {
        return
      }

      applyBox(entry.contentRect.width, entry.contentRect.height)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    let cancelled = false
    const measure = () => {
      if (!cancelled) {
        setMetrics(measureSummaryValueMetrics(fontSize, text))
      }
    }
    const fonts =
      typeof document !== 'undefined' && 'fonts' in document
        ? document.fonts
        : undefined
    const fontSpec = `700 ${fontSize * PX_PER_PT}px "Report Noto Sans"`

    measure()

    if (!fonts) {
      return () => {
        cancelled = true
      }
    }

    let fontsReady = false
    void Promise.resolve(fonts.load(fontSpec, text))
      .then(() => {
        fontsReady = true
        measure()
      })
      .catch(() => {
        fontsReady = true
        measure()
      })
    void fonts.ready.then(() => {
      if (fontsReady) {
        measure()
      }
    })
    const onLoadingDone = () => measure()
    fonts.addEventListener('loadingdone', onLoadingDone)

    return () => {
      cancelled = true
      fonts.removeEventListener('loadingdone', onLoadingDone)
    }
  }, [fontSize, text])

  const lineHeightPx = (fontSize + 1) * PX_PER_PT
  const placement =
    box && metrics
      ? placeSummaryText({
          boxWidth: box.width,
          boxHeight: box.height,
          fontSizePx: fontSize * PX_PER_PT,
          lineHeightPx,
          metrics,
        })
      : null

  return (
    <div
      className="rc-summary-value"
      ref={valueRef}
      style={{ fontSize: pt(fontSize), lineHeight: pt(fontSize + 1) }}
    >
      <span
        className="rc-summary-value-text"
        style={
          placement
            ? {
                left: `${placement.left}px`,
                top: `${placement.top}px`,
                lineHeight: `${placement.lineHeightPx}px`,
              }
            : {
                left: '50%',
                top: '50%',
                transform: 'translate(-50%, -50%)',
                lineHeight: `${lineHeightPx}px`,
              }
        }
      >
        {text}
      </span>
    </div>
  )
}

function SummarySection({ data }: { data: ReportPreviewData }) {
  const { summary, metrics, theme } = data
  // Keep the navy title bar at least as tall as its label so AGGREGATE and
  // AVERAGE never clip; full-height panels use 9.5pt, the dense panel 8.5pt.
  const labelSize = metrics.summaryHeight >= 28 ? 9.5 : 8.5
  const headerHeight = Math.max(
    labelSize + 0.6,
    Math.min(14, metrics.summaryHeight * 0.42),
  )
  const valueSize = Math.min(
    14,
    Math.max(9.5, (metrics.summaryHeight - headerHeight - 1.2) * 0.9),
  )

  return (
    <section className="rc-summary" style={{ height: pt(metrics.summaryHeight) }}>
      {summary.map((cell) => (
        <div
          className="rc-summary-cell"
          key={cell.label}
          style={{
            background: theme.cream,
            borderColor: theme.gold,
          }}
        >
          <div
            className="rc-summary-label"
            style={{
              background: theme.navy,
              borderColor: theme.gold,
              height: pt(headerHeight),
              fontSize: pt(labelSize),
            }}
          >
            {cell.label}
          </div>
          <SummaryValue text={cell.value} fontSize={valueSize} />
        </div>
      ))}
    </section>
  )
}

function RemarksSection({ data }: { data: ReportPreviewData }) {
  const { remarks, metrics, theme } = data
  const remarkBox = (
    box: { label: string; value: string },
    className = 'rc-remark',
  ) => (
    <div
      className={className}
      key={box.label}
      style={{
        minHeight: pt(metrics.remarksMin),
        borderColor: theme.gold,
      }}
    >
      <div
        className="rc-remark-label"
        style={{ fontSize: pt(metrics.remarkLabelSize) }}
      >
        {box.label}
      </div>
      <div
        className="rc-remark-value"
        style={{ fontSize: pt(metrics.remarkSize) }}
      >
        {box.value}
      </div>
    </div>
  )

  // Long teacher remarks use the full width with the three short remarks in a
  // row beneath, mirroring the PDF planner's compact composition.
  if (data.remarksSpan) {
    return (
      <section className="rc-remarks rc-remarks--span">
        {remarks.map((box, index) =>
          remarkBox(
            box,
            index === 0 ? 'rc-remark rc-remark--wide' : 'rc-remark',
          ),
        )}
      </section>
    )
  }

  return (
    <section className="rc-remarks">
      {remarks.map((box) => remarkBox(box))}
    </section>
  )
}

function SignatureSection({
  data,
  assets,
}: {
  data: ReportPreviewData
  assets: ReportPreviewAssetUrls
}) {
  const { signature, metrics, theme, template, page } = data
  const christmas = template === 'christmas'
  const lineOffset = Math.max(12, metrics.signatureHeight - 16)
  const lineWidth = christmas
    ? Math.min(500, page.contentWidthPt - 20)
    : 240
  const imageHeight = Math.min(60, Math.max(20, lineOffset - 4))

  return (
    <section
      className="rc-signature"
      style={{ minHeight: pt(metrics.signatureHeight) }}
    >
      {assets.signature ? (
        <img
          className="rc-signature-image"
          src={assets.signature}
          alt=""
          style={{ height: pt(imageHeight) }}
        />
      ) : null}

      <div style={{ height: pt(lineOffset) }} />
      <div
        className="rc-signature-line"
        style={{ width: pt(lineWidth), borderColor: theme.muted }}
      />

      {signature.name ? (
        <div className="rc-signature-name" style={{ fontSize: pt(13) }}>
          {signature.name}
        </div>
      ) : null}

      {signature.designation ? (
        <div className="rc-signature-caption" style={{ fontSize: pt(10) }}>
          {signature.designation}
        </div>
      ) : null}

      {signature.caption ? (
        <div
          className="rc-signature-caption"
          style={{ fontSize: pt(10.5), fontWeight: 700, color: theme.ink }}
        >
          {signature.caption}
        </div>
      ) : null}
    </section>
  )
}

function GradingSection({ data }: { data: ReportPreviewData }) {
  const { grading, metrics, theme } = data
  const headingWidth = Math.min(180, grading.widthPt * 0.36)
  const size = metrics.gradingSize

  return (
    <section
      className="rc-grading"
      style={{
        width: pt(grading.widthPt),
        borderColor: theme.darkGreen,
        background: theme.paleGreen,
        paddingTop: pt(2),
      }}
    >
      <div
        className="rc-grading-plaque"
        style={{
          width: pt(headingWidth),
          height: pt(Math.max(12, metrics.gradingHeader - 2)),
          fontSize: pt(size),
        }}
      >
        {grading.heading}
      </div>

      <div style={{ marginTop: pt(Math.max(1, metrics.gradingHeader - 14)) }}>
        {grading.rows.map((row, rowIndex) => (
          <div className="rc-grading-row" key={`grading-${rowIndex}`}>
            {row.map((band) => (
              <div
                className="rc-grading-band"
                key={band.label}
                style={{
                  minHeight: pt(metrics.gradingRow),
                  fontSize: pt(size),
                }}
              >
                <span className="rc-grading-label">{band.label}</span>
                {band.remark ? (
                  <span className="rc-grading-remark" style={{ color: theme.muted }}>
                    {band.remark}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        ))}
      </div>
    </section>
  )
}

function ChristmasDecorations({
  data,
  figures,
}: {
  data: ReportPreviewData
  figures: Partial<Record<ChristmasFigureKey, string>>
}) {
  return (
    <>
      <div className="rc-frame" aria-hidden="true">
        {FRAME_LINES.map((line) => (
          <div
            className="rc-frame-line"
            key={`frame-${line.inset}`}
            style={{
              top: pt(line.inset),
              left: pt(line.inset),
              right: pt(line.inset),
              bottom: pt(line.inset),
              borderWidth: pt(line.width),
              borderColor: line.color,
            }}
          />
        ))}
      </div>

      <div className="rc-decor" aria-hidden="true">
        {data.decorations.map((decoration, index) => {
          const url = figures[decoration.key]

          if (!url) {
            return null
          }

          return (
            <img
              className="rc-decor-image"
              key={`${decoration.key}-${index}`}
              src={url}
              alt=""
              style={{
                left: pt(decoration.xPt),
                top: pt(decoration.yPt),
                width: pt(decoration.widthPt),
                height: pt(decoration.heightPt),
              }}
            />
          )
        })}
      </div>
    </>
  )
}

function ReportPage({
  data,
  assets,
  figures,
  plan,
}: {
  data: ReportPreviewData
  assets: ReportPreviewAssetUrls
  figures: Partial<Record<ChristmasFigureKey, string>>
  plan: ReportPreviewPagePlan
}) {
  const christmas = data.template === 'christmas'
  const contentStyle: CSSProperties = {
    top: pt(data.page.releasedTopPt),
    left: pt(data.page.leftPt),
    right: pt(data.page.widthPt - data.page.rightPt),
    bottom: pt(
      data.page.heightPt -
        data.page.bottomPt +
        data.grading.bottomInsetPt,
    ),
    gap: pt(data.metrics.sectionGap),
  }

  return (
    <article
      className="rc-page"
      style={pageVariables(data)}
      aria-label={`${data.header.schoolName} report card${
        data.header.heading ? `, ${data.header.heading}` : ''
      }`}
    >
      {christmas ? (
        <ChristmasDecorations data={data} figures={figures} />
      ) : null}

      <div className="rc-content" style={contentStyle}>
        {plan.first ? (
          christmas ? (
            <ChristmasHeader data={data} assets={assets} />
          ) : (
            <StandardHeader data={data} assets={assets} />
          )
        ) : plan.continuationHeader ? (
          <ContinuationHeader data={data} />
        ) : null}

        {plan.first ? <InfoSection data={data} /> : null}

        {plan.rowIndices.length > 0 ? (
          <AcademicSection
            data={data}
            rowIndices={plan.rowIndices}
            continued={!plan.first}
          />
        ) : null}

        {plan.showBottom ? (
          <>
            <SummarySection data={data} />
            <RemarksSection data={data} />
            <div className="rc-bottom-group">
              <SignatureSection data={data} assets={assets} />
              <GradingSection data={data} />
            </div>
          </>
        ) : null}
      </div>

      <div
        className={`rc-footer ${christmas ? 'rc-footer--christmas' : ''}`}
        style={
          christmas
            ? {
                bottom: pt(32),
                width: pt(Math.min(data.page.contentWidthPt - 40, 380)),
                height: pt(23),
                fontSize: pt(Math.max(data.metrics.footerSize, 9)),
                color: data.theme.white,
                background: data.theme.green,
                borderColor: data.theme.gold,
                padding: `0 ${pt(8)}`,
              }
            : {
                bottom: pt(16),
                width: pt(Math.min(data.page.contentWidthPt - 20, 300)),
                height: pt(13),
                fontSize: pt(data.metrics.footerSize),
                color: data.theme.muted,
                padding: `0 ${pt(6)}`,
              }
        }
      >
        {data.footer}
      </div>
    </article>
  )
}

function PrintPortal({
  data,
  assets,
  figures,
}: {
  data: ReportPreviewData
  assets: ReportPreviewAssetUrls
  figures: Partial<Record<ChristmasFigureKey, string>>
}) {
  const [host] = useState<HTMLDivElement | null>(() => {
    if (typeof document === 'undefined') {
      return null
    }

    const element = document.createElement('div')
    element.className = 'report-print-root'
    return element
  })

  useEffect(() => {
    if (!host) {
      return
    }

    document.body.appendChild(host)
    return () => host.remove()
  }, [host])

  if (!host) {
    return null
  }

  return createPortal(
    <>
      {pagesOf(data).map((plan, index) => (
        <ReportPage
          key={`print-page-${index}`}
          data={data}
          assets={assets}
          figures={figures}
          plan={plan}
        />
      ))}
    </>,
    host,
  )
}

const PAGE_GAP_PT = 24

function pagesOf(data: ReportPreviewData): ReportPreviewPagePlan[] {
  if (data.pages && data.pages.length > 0) {
    return data.pages
  }

  return [
    {
      rowIndices: data.academic.rows.map((_, index) => index),
      first: true,
      continuationHeader: false,
      showBottom: true,
    },
  ]
}

export interface ReportPreviewProps {
  data: ReportPreviewData
  assets: ReportPreviewAssetUrls
  figures: Partial<Record<ChristmasFigureKey, string>>
  children?: ReactNode
}

export default function ReportPreview({
  data,
  assets,
  figures,
  children,
}: ReportPreviewProps) {
  const stageRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  const [narrow, setNarrow] = useState(false)
  const [readable, setReadable] = useState(false)

  useEffect(() => {
    const element = stageRef.current

    if (!element) {
      return
    }

    const measure = () => {
      const available = Math.max(0, element.clientWidth - 32)
      const natural = data.page.widthPt * PX_PER_PT

      if (available <= 0 || natural <= 0) {
        return
      }

      setNarrow(available < 520)
      setScale(
        Math.min(
          MAX_SCREEN_SCALE,
          Math.max(MIN_SCREEN_SCALE, available / natural),
        ),
      )
    }

    measure()

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }

    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [data.page.widthPt])

  const pages = pagesOf(data)
  const effectiveScale = readable && narrow ? 1 : scale
  const naturalWidth = data.page.widthPt * PX_PER_PT
  const stackHeightPt =
    pages.length * data.page.heightPt + (pages.length - 1) * PAGE_GAP_PT
  const stackHeight = stackHeightPt * PX_PER_PT * effectiveScale

  return (
    <>
      <div
        className={`rc-stage ${readable && narrow ? 'rc-stage--readable' : ''}`}
        ref={stageRef}
      >
        {children}
        {narrow ? (
          <div className="rc-stage-tools">
            <button
              type="button"
              className="rc-zoom-toggle"
              aria-pressed={readable}
              onClick={() => setReadable((value) => !value)}
            >
              {readable ? 'Fit page to screen' : 'Read at full size'}
            </button>
          </div>
        ) : null}
        <div
          className="rc-scale-box"
          style={{
            height: `${stackHeight}px`,
            width: readable && narrow ? `${naturalWidth}px` : '100%',
          }}
        >
          <div
            className="rc-scale"
            style={{ transform: `translateX(-50%) scale(${effectiveScale})` }}
          >
            {pages.map((plan, index) => (
              <ReportPage
                key={`page-${index}`}
                data={data}
                assets={assets}
                figures={figures}
                plan={plan}
              />
            ))}
          </div>
        </div>
      </div>
      <PrintPortal data={data} assets={assets} figures={figures} />
    </>
  )
}
