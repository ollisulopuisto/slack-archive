import React from "react";

import { useRender } from "./render-context.js";
import { getName } from "./users.js";
import { nameHistory } from "./user-names.js";
import { Avatar, GapNotice, nameKinds, profileHref } from "./page-parts.js";
import { HtmlPage } from "./page-shell.js";

export const NamesPage: React.FunctionComponent = () => {
  const { users, userNames, botIds, profileIds } = useRender();

  const people = nameHistory(userNames, botIds, profileIds).map((person) => ({
    ...person,
    current: getName(person.userId, users),
  }));

  const day = (iso: string) => iso.slice(0, 10);

  return (
    <HtmlPage
      meta={{
        title: "Names over the years",
        description: `${people.length} people and every name they have gone by, recovered from the messages themselves.`,
      }}
    >
      <div id="names">
        <h1>Names over the years</h1>
        <p className="topic">
          {people.length} people,{" "}
          {people.reduce((n, p) => n + p.names.length, 0)} names. Slack keeps no
          rename history - these were recovered from the messages themselves,
          and are kept from here on.
        </p>

        <GapNotice />
        {people.map((person) => (
          <div className="person" key={person.userId}>
            <h2>
              <Avatar userId={person.userId} />{" "}
              {profileHref(person.userId, profileIds) ? (
                <a href={profileHref(person.userId, profileIds)}>
                  {person.current}
                </a>
              ) : (
                person.current
              )}
            </h2>
            <table>
              <tbody>
                {person.names.map((name) => (
                  <tr key={name.nick}>
                    <td className="timestamp">
                      {day(name.first)}
                      {day(name.last) !== day(name.first)
                        ? ` - ${day(name.last)}`
                        : ""}
                    </td>
                    <td className="sender">{name.nick}</td>
                    <td className="kind">{nameKinds(name)}</td>
                    <td className="timestamp">{name.sources.join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </HtmlPage>
  );
};
