"use client";
import { useState } from "react";
import { invite, removeMember, useNas } from "@/lib/nas";
import { toast } from "@/lib/store";
import { Btn } from "./ui";

/** Settings, Users: who can use this NAS. */
export function People() {
  const { user, owner, members, invited, nas } = useNas(), [name, setName] = useState(""), [link, setLink] = useState(""), [err, setErr] = useState(""), [sure, setSure] = useState("");
  const add = async (who: string) => {
    const r = await invite(who);
    setErr(r.error ?? ""); setLink(r.link ?? "");
    if (!r.error) setName("");
  };
  const remove = async (who: string) => { if (sure !== who) return setSure(who); setSure(""); setLink(""); if (!(await removeMember(who))) toast(`${who} could not be removed.`); };
  if (!owner) return <section className="grp"><div><div className="line"><span>{user}<small>You are using {nas}, which belongs to someone else</small></span></div></div><p>Your own folders are not shown to the others in the apps. Everyone sees the Family folder. The owner looks after the NAS itself and can reach everything on it.</p></section>;
  return <>
    <section className="grp"><h3>People</h3><div>
      <div className="line"><span>{user}<small>Owner</small></span></div>
      {members.map((m) => <div className="line" key={m}><span>{m}<small>Own folders, and the Family folder</small></span><Btn danger onClick={() => void remove(m)}>{sure === m ? `Really remove ${m}?` : "Remove"}</Btn></div>)}
      {invited.map((m) => <div className="line" key={"i" + m}><span>{m}<small>Invited, has not joined yet</small></span><span className="btns"><Btn onClick={() => void add(m)}>New link</Btn><Btn danger onClick={() => void removeMember(m)}>Take back</Btn></span></div>)}
    </div><p>Removing someone keeps their files on the NAS. Only you can use the terminal, and through it you can reach everyone’s files.</p></section>
    <section className="grp"><h3>Invite someone</h3><div>
      <form className="turn-add one" onSubmit={(e) => { e.preventDefault(); void add(name.trim()); }}><input className="field" value={name} placeholder="User name, for example mom" aria-label="User name to invite" autoCapitalize="off" autoComplete="off" spellCheck={false} maxLength={40} onChange={(e) => setName(e.target.value)} /><Btn primary type="submit" disabled={!name.trim()}>Invite</Btn></form>
      {link && <div className="line join-link"><code>{link}</code><Btn onClick={() => void navigator.clipboard.writeText(link).then(() => toast("Link copied"))}>Copy</Btn></div>}
    </div>{err ? <p role="alert">{err}</p> : <p>{link ? "Send them this link, and only them: whoever opens it first gets the account. It works once, for 7 days." : "You get a link to send. They choose their own password with it."}</p>}</section></>;
}
