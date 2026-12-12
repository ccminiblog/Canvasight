import * as RadixDropdownMenu from "@radix-ui/react-dropdown-menu";
import { useRef, type ReactElement } from "react";
import type { ConnectedNodeKind, ConnectedNodeMenuRequest } from "../application/CanvasActionsContext";
import { useI18n } from "../lib/i18n";
import { ActionMenuItem } from "./ui/action-menu-item";

export interface ConnectedNodeMenuOption<Kind extends string> {
  kind: Kind;
  label: string;
  icon: string;
}

interface ConnectedNodeMenuBaseProps {
  request: ConnectedNodeMenuRequest;
  onClose: () => void;
  restoreFocusOnSelect?: boolean;
}

type ConnectedNodeMenuProps<Kind extends string> = ConnectedNodeMenuBaseProps & (
  | { options?: undefined; onSelect: (kind: ConnectedNodeKind) => void }
  | { options: readonly ConnectedNodeMenuOption<Kind>[]; onSelect: (kind: Kind) => void }
);

export function ConnectedNodeMenu<Kind extends string>({ request, onClose, options, onSelect, restoreFocusOnSelect = true }: ConnectedNodeMenuProps<Kind>): ReactElement {
  const { t } = useI18n();
  const selectedOption = useRef(false);
  return (
    <RadixDropdownMenu.Root key={request.id} open onOpenChange={(open) => { if (!open) onClose(); }}>
      <RadixDropdownMenu.Trigger asChild>
        <button
          className="connected-node-menu-anchor"
          type="button"
          tabIndex={-1}
          aria-label={t("nodeCreation.menu")}
          style={{ left: request.anchor.clientX, top: request.anchor.clientY }}
        />
      </RadixDropdownMenu.Trigger>
      <RadixDropdownMenu.Portal>
        <RadixDropdownMenu.Content
          className="dropdown-content node-action-menu connected-node-menu"
          side={request.dropPosition ? "right" : request.side}
          align="center"
          sideOffset={8}
          collisionPadding={12}
          aria-label={t("nodeCreation.menu")}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (restoreFocusOnSelect || !selectedOption.current) request.anchor.focusTarget?.focus();
          }}
        >
          {options !== undefined ? options.map(({ kind, label, icon }) => (
            <RadixDropdownMenu.Item key={kind} asChild onSelect={() => {
              selectedOption.current = true;
              onSelect(kind);
            }}>
              <ActionMenuItem icon={icon} label={label} />
            </RadixDropdownMenu.Item>
          )) : (
            <>
              <RadixDropdownMenu.Item asChild onSelect={() => onSelect("task")}>
                <ActionMenuItem icon="tasks" label={t("nodeCreation.task")} />
              </RadixDropdownMenu.Item>
              <RadixDropdownMenu.Item asChild onSelect={() => onSelect("file")}>
                <ActionMenuItem icon="upload-documents" label={t("nodeCreation.file")} />
              </RadixDropdownMenu.Item>
              <RadixDropdownMenu.Item asChild onSelect={() => onSelect("media")}>
                <ActionMenuItem icon="image-square" label={t("nodeCreation.media")} />
              </RadixDropdownMenu.Item>
            </>
          )}
        </RadixDropdownMenu.Content>
      </RadixDropdownMenu.Portal>
    </RadixDropdownMenu.Root>
  );
}
