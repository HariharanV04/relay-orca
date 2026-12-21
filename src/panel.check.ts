// `orca plugin check` renders the panel once per scenario, each with the worker on a fresh host.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  signedOut: {},
  withUnread: { storage: { unread: 2, recent: [
    { type: 'message', channel: 'hari-1-docuflow-1', id: 12, from: 'leo-2', turn: 3, at: 1797836015744 },
    { type: 'message', channel: 'leo-2-git-1', id: 9, from: 'leo-2', turn: 2, at: 1797835015744 }
  ] } }
})
