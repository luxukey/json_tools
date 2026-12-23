import type { ReactNode } from "react";
import { Container, ContainerContent, ContainerHeader } from "@/components/Container";
import CommandSearchInput from "@/components/ui/search/CommandSearchInput";
import { LeftPanelButtons } from "@/containers/editor/components";
import Editor from "@/containers/editor/editor/Editor";
import { isDesktop } from "@/lib/editor/platform";

export default function LeftPanel({
  textOnly = false,
  desktopHeader,
}: {
  textOnly?: boolean;
  desktopHeader?: ReactNode;
}) {
  return (
    <Container>
      {isDesktop
        ? desktopHeader && (
            <ContainerHeader className="flex h-9 shrink-0 items-center px-2">{desktopHeader}</ContainerHeader>
          )
        : !textOnly && (
            <ContainerHeader>
              <CommandSearchInput />
              <LeftPanelButtons />
            </ContainerHeader>
          )}
      <ContainerContent fill={isDesktop}>
        <Editor kind="main" />
      </ContainerContent>
    </Container>
  );
}
