import {describe,expect,it} from "vitest";
import {getAvailableBalanceMinor} from "./dashboardData";

describe("getAvailableBalanceMinor",()=>{
  it("totals bank and cash balances in the selected currency only",()=>{
    const accounts=[
      {account_type:"bank",currency:"INR",balanceMinor:125_000},
      {account_type:"cash",currency:"inr",balanceMinor:4_500},
      {account_type:"bank",currency:"USD",balanceMinor:90_000},
      {account_type:"credit_card",currency:"INR",balanceMinor:-30_000},
      {account_type:"investment",currency:"INR",balanceMinor:200_000}
    ];

    expect(getAvailableBalanceMinor(accounts,"inr")).toBe(129_500);
  });

  it("returns zero when there are no eligible accounts",()=>{
    expect(getAvailableBalanceMinor([],"INR")).toBe(0);
  });
});
