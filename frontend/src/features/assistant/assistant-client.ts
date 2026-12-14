import { api } from '@/lib/api';
import type { Proposal } from '@/types';

export function startAssistantChat(
  storeId: string | null,
  token: string | null,
  signal?: AbortSignal,
) {
  return api<{ id: string }>('/assistant/conversations', {
    method: 'POST',
    token,
    signal,
    body: { storeId },
  });
}

export function askAssistant(
  id: string,
  message: string,
  token: string | null,
  options: { budget?: number; signal?: AbortSignal } = {},
) {
  return api<{
    answer: string;
    sources?: { id: string; title: string }[];
    proposal: Proposal | null;
    modelVersion?: string;
    chooseStore?: boolean;
    guide?: { id: string; title: string; link?: { href: string; title: string } }[];
    purchases?: {
      id: string;
      code: string;
      storeName: string;
      createdAt: string;
      total: number;
      items: { name: string; quantity: number }[];
    }[];
    products?: { skuId: string; name: string; unitPrice: number }[];
  }>(`/assistant/conversations/${id}/messages`, {
    method: 'POST',
    token,
    signal: options.signal,
    timeoutMs: 35000,
    body: { message, budget: options.budget },
  });
}

export function confirmAssistantCart(proposal: Proposal, storeId: string, token: string | null) {
  return api(`/assistant/proposals/${proposal.id}/apply`, {
    method: 'POST',
    token,
    idempotent: true,
    body: {
      confirmationToken: proposal.confirmationToken,
      expectedCartVersion: proposal.expectedCartVersion,
      expectedStoreId: storeId,
    },
  });
}
