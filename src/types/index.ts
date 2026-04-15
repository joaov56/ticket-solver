export interface JiraIssue {
  key: string;
  fields: {
    summary: string;
    description: string | null;
    labels: string[];
    priority: { name: string } | null;
    issuetype: { name: string };
    reporter: { displayName: string } | null;
    created: string;
  };
}

export interface JiraWebhookPayload {
  webhookEvent: string;
  issue: JiraIssue;
  issue_event_type_name?: string;
}

export interface BugTicket {
  key: string;
  summary: string;
  description: string;
  priority: string;
  reporter: string;
  labels: string[];
  url: string;
}
