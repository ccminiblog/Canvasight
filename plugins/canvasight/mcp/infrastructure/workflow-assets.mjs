import fsp from "node:fs/promises";
import path from "node:path";
import { WorkflowError, workflowReferencesFile } from "../domain/workflow.mjs";

export async function resolveWorkflowArtifact(projectPath, relativeFile, workflow) {
  const missing = () => new WorkflowError(404, "Artifact is unavailable in this project.", "workflow_artifact_missing");
  if (typeof relativeFile !== "string" || !workflowReferencesFile(workflow, relativeFile)) throw missing();
  const root = await fsp.realpath(projectPath);
  try {
    const real = await fsp.realpath(path.resolve(root, relativeFile));
    const relative = path.relative(root, real);
    if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative) || !(await fsp.stat(real)).isFile()) throw missing();
    return real;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") throw missing();
    throw error;
  }
}


export function createWorkflowAssetNormalizer({ HttpError, isPathInside, normalizeManagedGraphAsset, scatterAssetsDir, toRelativeProjectPath }) {
  async function normalizeWorkflowAssetAttachment(value, projectPath) {
    const fieldPath = "attachment";
    if (typeof value?.id !== "string" || !value.id.trim() ||
        (value.storedPath !== undefined && (typeof value.storedPath !== "string" || (value.storedPath && !path.isAbsolute(value.storedPath))))) {
      throw new HttpError(400, "attachment must identify a managed project asset", "invalid_workflow_asset");
    }
    const attachment = normalizeManagedGraphAsset(value, projectPath, fieldPath);
    const [realProjectRoot, realAssetsRoot, realFile, stat] = await Promise.all([
      fsp.realpath(projectPath), fsp.realpath(scatterAssetsDir(projectPath)), fsp.realpath(attachment.storedPath), fsp.lstat(attachment.storedPath)
    ]).catch(error => {
      if (error?.code !== "ENOENT") throw error;
      throw new HttpError(400, "attachment must reference an available managed project asset", "invalid_workflow_asset");
    });
    if (realAssetsRoot !== path.join(realProjectRoot, ".scatter", "assets") || !isPathInside(realFile, realAssetsRoot) || !stat.isFile() || stat.isSymbolicLink()) {
      throw new HttpError(400, "attachment must reference a regular managed project asset", "invalid_workflow_asset");
    }
    return { ...attachment, relativePath: toRelativeProjectPath(projectPath, attachment.storedPath), fileUrl: "", size: stat.size };
  }

  return async function normalizeWorkflowAssetChange(projectPath, change) {
    switch (change?.action) {
      case "add-assets":
        if (!Array.isArray(change.attachments) || !change.attachments.length) throw new HttpError(400, "attachments must contain at least one managed project asset", "invalid_workflow_asset");
        return { ...change, attachments: await Promise.all(change.attachments.map(attachment => normalizeWorkflowAssetAttachment(attachment, projectPath))) };
      case "replace-asset":
        return { ...change, attachment: await normalizeWorkflowAssetAttachment(change.attachment, projectPath) };
      case "set-assets":
        if (!Array.isArray(change.assets)) throw new HttpError(400, "assets must be an array", "invalid_workflow_asset");
        return { ...change, assets: await Promise.all(change.assets.map(async asset => ({
          ...asset, attachment: await normalizeWorkflowAssetAttachment(asset?.attachment, projectPath)
        }))) };
      default:
        return change;
    }
  };
}
