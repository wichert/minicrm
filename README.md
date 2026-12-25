# MiniCRM

**MiniCRM helps a team handle a shared mailbox together.** If several people answer mail for an address like `support@` or `sales@`, MiniCRM shows who is dealing with what, which customers are still waiting, and what has been finished.

MiniCRM builds on top of standard IMAP mailboxes, and reads and stores all mails there. This allows people to keep using other mail clients or webmail in parallel.

![The MiniCRM inbox: a list of customer conversations, showing for each one who handles it, its status, and how long the customer has been waiting](./docs/images/inbox.png)

## What it does for you

- **Nothing gets forgotten.** Every conversation is new, in progress, or completed, and you can see how long each customer has been waiting.
- **No double replies.** Every conversation can be assigned to to one person, who is then responsible for handling it.
- **All context at hand.** All messages, replies, and attachments of a conversation are shown together, with links to other conversations with the same customer.
- **Several mailboxes, one screen.** Handle support and sales side by side. Everybody only sees the mailboxes they have access to.
- **Safe to open.** Email is cleaned up before it is shown, and images from other websites are only loaded when you ask for them.
- **Works on your phone.** Open it in the browser, or add it to your home screen.
- **Secure authentication.** Secure authentication is difficult to get right. MiniCRM does not try to do this itself, but relies on an OpenID Connect (Keycloak, Kanidm, Zitadel, Okta, Entra, etc.) service.

![An open conversation next to the list, with a reply being written](./docs/images/conversation.png)

## Keep using your own mail program

MiniCRM is not all-or-nothing. Your mail stays in your own mailbox, and colleagues who prefer webmail, Outlook, Apple Mail, Thunderbird, or any other program that uses IMAP can keep working there. Both sides stay up to date:

| When somebody… | …this happens |
|---|---|
| replies from their own mail program | The reply appears in the conversation in MiniCRM, and a new conversation becomes *in progress*. |
| replies in MiniCRM | The reply is also stored in the `Sent` folder of the mailbox. |
| completes a conversation in MiniCRM | Its messages move from the inbox to the `Archive` folder. |
| marks a conversation as spam in MiniCRM | Its messages move to the `Junk` folder. |
| deletes old mail from the `Archive` folder | Nothing changes in MiniCRM: it keeps its own copy of the conversation. |

MiniCRM does not mark messages as read, so unread mail stays unread for everybody else. You can start with one or two people, and if you ever stop using MiniCRM, your mail is still in your mailbox.

Two things to know:

- Replies from another mail program are only seen when that program saves them in the `Sent` folder of the shared mailbox.
- Moving a message to another folder in your mail program does not complete the conversation in MiniCRM. Do that in MiniCRM itself.

## How it works

1. **A customer sends an email.** It appears in MiniCRM as a new conversation, assigned to the person you chose for that mailbox. If you chose nobody, it waits until somebody takes it.
2. **You reply.** The conversation is now in progress. Drafts are saved while you type, and you can attach files.
3. **You click _Mark complete_.** The conversation leaves your list, and the next one opens.
4. **The customer writes again later?** You get a new conversation that links to the old one, and one click joins them together.

<p align="center">
  <img src="./docs/images/phone.png" width="520" alt="MiniCRM on a phone: the list of conversations, and an open conversation">
</p>

## Try it on your own computer

You can try MiniCRM with made-up customers and email, without connecting a real mailbox. You need [Git](https://git-scm.com/downloads) and [Docker](https://docs.docker.com/get-started/get-docker/).

```bash
git clone https://github.com/wichert/minicrm.git
cd minicrm
docker compose up --build -d
```

The first start takes a few minutes. Then open <http://localhost:8080/threads>; you are signed in automatically.

Feel free to click on everything: replies are not sent to anybody. You can see them at <http://localhost:8025>.

To stop, and remove all demo data:

```bash
docker compose down -v
```

This demo is only for trying things out. Does it not start, or do you want to know what is in it? See [Docker Compose test stack](./docs/deployment.md#docker-compose-test-stack).

## Use it for your team

Somebody with experience in running web applications should install MiniCRM. They need:

- a mailbox that supports IMAP and SMTP, with a username and password,
- a PostgreSQL database, and
- a sign-in service that supports OpenID Connect, such as Keycloak, Authentik, Microsoft Entra ID, Kanidm, or Zitadel.

The [deployment guide](./docs/deployment.md) explains the installation and lists every setting.

## More documentation

- [Deployment guide](./docs/deployment.md): installing and configuring MiniCRM.
- [Technical documentation](./docs/README.md): how MiniCRM is designed, including mail handling, sign-in, storage, and security.
- [Development and testing](./docs/testing.md): for people who want to change MiniCRM.
- [Changelog](./CHANGELOG.md): what is new in each version.
