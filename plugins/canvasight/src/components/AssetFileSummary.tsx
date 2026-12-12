import { assetExtension, fileIconName } from "../lib/assetPresentation";
import { useI18n } from "../lib/i18n";
import { formatBytes } from "../lib/utils";
import { Icon } from "./ui/icon";

interface AssetFileSummaryProps {
  name: string;
  mime?: string;
  sizeBytes?: number;
  label?: string;
  description?: string;
  compact?: boolean;
}

/** Shared ordinary-file face for canvas nodes and files referenced by a workflow. */
export function AssetFileSummary({ name, mime = "", sizeBytes, label, description, compact = false }: AssetFileSummaryProps) {
  const { t } = useI18n();
  const fileType = assetExtension(name).toUpperCase() || t("asset.file");
  const meta = [fileType];
  if (sizeBytes !== undefined) meta.push(formatBytes(sizeBytes));
  if (label && label !== name) meta.push(name);
  if (description) meta.push(description);
  return (
    <span className="asset-file-summary">
      <Icon className="asset-file-icon" name={fileIconName(name, mime)} size={compact ? 28 : 48} />
      <span className="asset-file-copy">
        <span className="asset-file-name" title={compact ? undefined : name}>{label || name}</span>
        <span className="asset-file-meta">{meta.join(" · ")}</span>
      </span>
    </span>
  );
}
