import {
  Action,
  ActionPanel,
  closeMainWindow,
  environment,
  Form,
  getPreferenceValues,
  Icon,
  Image,
  LaunchProps,
  open,
  showToast,
  Toast,
} from "@raycast/api";
import { FormValidation, useForm } from "@raycast/utils";
import { useEffect, useMemo, useState } from "react";

import CreateMessagesQuicklink from "./components/CreateMessagesQuicklink";
import HardReloadCache from "./components/HardReloadCache";
import { contactImageSource, fuzzySearch, getMessagesUrl, sendMessage } from "./helpers";
import { useMessageRecipients } from "./hooks/useMessageRecipients";
import { recipientTitle, type Recipient } from "./recipient-catalog";

function createDeeplink(contactId: string, text: string) {
  const protocol = environment.raycastVersion.includes("alpha") ? "raycastinternal://" : "raycast://";
  const context = encodeURIComponent(JSON.stringify({ contactId, text }));
  return `${protocol}extensions/thomaslombart/messages/send-message?launchContext=${context}`;
}

function contactIcon(imageData: string | null): Image.ImageLike {
  const source = contactImageSource(imageData);
  return source ? { source, mask: Image.Mask.Circle } : Icon.Person;
}

type Values = { text: string; chat: string; closeMainWindow?: boolean };
type LaunchContext = { contactId: string; text: string };

// Tiers run from strongest to weakest, and the first tier with any match decides.
function matchRecipients(recipients: Recipient[], query: string): { matches: Recipient[]; isExact: boolean } {
  const target = query.toLowerCase();
  const name = (recipient: Recipient) => recipient.displayName.toLowerCase();
  const identifier = (recipient: Recipient) => recipient.chat_identifier.toLowerCase();
  // Fuzzy terms can each land on a different group participant, so a spaced number matches unrelated groups.
  const looksLikePhoneNumber = /^[\d\s()+-]+$/.test(query);
  const tiers: ((recipient: Recipient) => boolean)[] = [
    (recipient) => name(recipient) === target || identifier(recipient) === target,
    (recipient) => name(recipient).startsWith(target),
    (recipient) => name(recipient).includes(target) || identifier(recipient).includes(target),
    (recipient) => !looksLikePhoneNumber && fuzzySearch(recipient.keywords.join(" "), target.split(/\s+/)),
  ];
  for (const [index, tier] of tiers.entries()) {
    const matches = recipients.filter(tier);
    if (matches.length > 0) return { matches, isExact: index === 0 };
  }
  return { matches: [], isExact: false };
}

export default function Command({
  arguments: { text: textArgument = "", to = "" },
  draftValues,
  launchContext,
}: LaunchProps<{ arguments: Arguments.SendMessage; draftValues: Values; launchContext: LaunchContext }>) {
  const recipientQuery = to.trim();
  const [isResolvingRecipient, setIsResolvingRecipient] = useState(Boolean(recipientQuery));
  const { shouldCloseMainWindow } = getPreferenceValues<{ shouldCloseMainWindow?: boolean }>();
  const { recents, contacts, isLoadingRecipients, isRecipientCatalogSettled, permissionView, hardReload } =
    useMessageRecipients();
  const recipientCatalog = useMemo(() => [...(recents ?? []), ...(contacts ?? [])], [contacts, recents]);
  const { itemProps, handleSubmit, values, reset, focus, setValue } = useForm<Values>({
    async onSubmit(values) {
      const recipient = recipientCatalog.find((candidate) => candidate.id === values.chat);
      if (!recipient) {
        await showToast({ style: Toast.Style.Failure, title: "Could not find chat" });
        return;
      }

      const result = await sendMessage({
        address: recipient.chat_identifier,
        text: values.text,
        service_name: recipient.service_name,
        group_name: recipient.group_name,
        chat_guid: recipient.chat_guid,
      });
      if (result !== "Success") {
        await showToast({ style: Toast.Style.Failure, title: "Could not send message", message: result });
        return;
      }

      if (shouldCloseMainWindow) await closeMainWindow({ clearRootSearch: true });
      await showToast({
        style: Toast.Style.Success,
        title: `Sent Message to ${recipient.displayName}`,
        message: values.text,
        primaryAction: {
          title: "Open Chat in Messages",
          async onAction() {
            await open(getMessagesUrl(recipient));
          },
        },
      });
      reset({ text: "" });
    },
    initialValues: {
      chat: recipientQuery ? "" : (draftValues?.chat ?? launchContext?.contactId ?? ""),
      text: textArgument.trim() ? textArgument : (draftValues?.text ?? launchContext?.text ?? ""),
    },
    validation: { chat: FormValidation.Required, text: FormValidation.Required },
  });
  const recipient = recipientCatalog.find((candidate) => candidate.id === values.chat);

  useEffect(() => {
    if (launchContext?.contactId) focus("text");
  }, [focus, launchContext?.contactId]);

  // Do not clear drafts until live chats and contacts have finished refreshing.
  useEffect(() => {
    if ((!recents && !contacts) || !isRecipientCatalogSettled || !values.chat) return;
    if (!recipientCatalog.some((candidate) => candidate.id === values.chat)) setValue("chat", "");
  }, [contacts, isRecipientCatalogSettled, recipientCatalog, recents, setValue, values.chat]);

  // Match the `to` argument only once live chats and contacts have finished refreshing.
  useEffect(() => {
    if (!isResolvingRecipient || !isRecipientCatalogSettled) return;
    setIsResolvingRecipient(false);
    if (values.chat) return;

    const { matches, isExact } = matchRecipients(recipientCatalog, recipientQuery);
    if (matches.length === 1) {
      setValue("chat", matches[0].id);
      if (isExact && textArgument.trim()) handleSubmit({ ...values, chat: matches[0].id });
      else focus("text");
      return;
    }
    showToast({
      style: Toast.Style.Failure,
      title:
        matches.length > 0
          ? `${matches.length} chats match "${recipientQuery}"`
          : `No chat matches "${recipientQuery}"`,
    });
  }, [
    focus,
    handleSubmit,
    isRecipientCatalogSettled,
    isResolvingRecipient,
    recipientCatalog,
    recipientQuery,
    setValue,
    textArgument,
    values,
  ]);

  if (permissionView) return permissionView;
  return (
    <Form
      isLoading={isLoadingRecipients || isResolvingRecipient}
      actions={
        <ActionPanel>
          <Action.SubmitForm icon={Icon.SpeechBubble} title="Send Message" onSubmit={handleSubmit} />
          {recipient ? (
            <ActionPanel.Section>
              <CreateMessagesQuicklink chat={recipient} />
              <Action.CreateQuicklink
                title="Create Raycast Quicklink"
                quicklink={{
                  link: createDeeplink(values.chat, values.text),
                  name: `Send Message to ${recipient.displayName}`,
                }}
              />
            </ActionPanel.Section>
          ) : null}
          <ActionPanel.Section>
            <HardReloadCache onReload={hardReload} />
          </ActionPanel.Section>
        </ActionPanel>
      }
      enableDrafts
    >
      <Form.Dropdown {...itemProps.chat} title="Chat" isLoading={isLoadingRecipients} storeValue>
        <Form.Dropdown.Section title="Recents">
          {(recents ?? []).map((candidate) => (
            <Form.Dropdown.Item
              key={candidate.id}
              title={recipientTitle(candidate)}
              icon={candidate.avatar}
              keywords={candidate.keywords}
              value={candidate.id}
            />
          ))}
        </Form.Dropdown.Section>
        <Form.Dropdown.Section title="Contacts">
          {(contacts ?? []).map((candidate) => (
            <Form.Dropdown.Item
              key={candidate.id}
              title={recipientTitle(candidate)}
              icon={contactIcon(candidate.imageData)}
              keywords={candidate.keywords}
              value={candidate.id}
            />
          ))}
        </Form.Dropdown.Section>
      </Form.Dropdown>
      <Form.TextArea {...itemProps.text} title="Message" />
    </Form>
  );
}
