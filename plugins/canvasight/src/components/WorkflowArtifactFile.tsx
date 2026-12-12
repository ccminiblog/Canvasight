import { useI18n } from "../lib/i18n";
import { AssetFileSummary } from "./AssetFileSummary";
import { Icon } from "./ui/icon";
import { TooltipAnchor } from "./ui/tooltip";
import "../styles/workflow-artifact-file.css";

interface WorkflowArtifactFileProps {
  path: string;
  onOpen: (path: string) => void;
  label?: string;
  description?: string;
}

/** Reveal an already registered project artifact with Canvasight's workflow file action. */
export function WorkflowArtifactFile({ path, onOpen, label, description }: WorkflowArtifactFileProps) {
  const { language } = useI18n();
  const name = path.split("/").pop() || path;
  const action = language === "zh" ? "在文件夹中定位" : "Reveal in folder";
  const tooltip = <>{action}<span className="workflow-artifact-path">{path}</span></>;
  return (
    <TooltipAnchor className="workflow-artifact-anchor" tooltipClassName="kit-tooltip-wrap" label={tooltip} align="start" side="bottom">
      <button className="workflow-artifact-file nodrag nopan" type="button"
        aria-label={`${label || name} · ${action} ${path}`} onClick={() => onOpen(path)}>
        <AssetFileSummary name={name} label={label} description={description} compact />
        <Icon name="folder-open" size={16} className="workflow-artifact-reveal" />
      </button>
    </TooltipAnchor>
  );
}
