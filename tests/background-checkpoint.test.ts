import { expect, test } from "bun:test"
import { outstandingReports } from "../src/dag/background-checkpoint"

test("2.7 compaction only reports structured outstanding work for this session", () => {
  const sessionID = "s"
  const checkpoint = {type:"compaction",status:"completed",metadata:{background:[
    {kind:"shell",sessionID,shellID:"check"}, {kind:"shell",sessionID,shellID:"server",persistent:true},
    {kind:"codemode",sessionID,jobID:"job"}, {kind:"image",sessionID,path:"img"}, {kind:"video",sessionID:"other",path:"other"},
  ]}}
  const report = (metadata: object) => ({type:"synthetic",metadata})
  expect(outstandingReports(sessionID,[checkpoint])).toBe(3)
  expect(outstandingReports(sessionID,[checkpoint,report({source:"shell",shellID:"check"}),report({source:"codemode",jobID:"job"}),report({source:"generate_image",path:"img"})])).toBe(0)
})

test("lost completion cannot be replaced by prose, another job's notice or an earlier subagent turn", () => {
  const shell = (persistent: boolean) => ({type:"tool",name:"shell",state:{status:"completed",input:{persistent},output:{shellID:persistent?"p":"s"}}})
  const call = {type:"assistant",content:[shell(true),shell(false),{type:"tool",name:"subagent",state:{status:"completed",output:{sessionID:"child",status:"running"}}}]}
  const notice = {type:"synthetic",metadata:{source:"subagent",childID:"child"}}
  expect(outstandingReports("owner",[notice,call,{type:"user",text:"<background-result>done</background-result>"}])).toBe(2)
  expect(outstandingReports("owner",[call,notice,{type:"synthetic",metadata:{source:"shell",shellID:"s"}}])).toBe(0)
})
