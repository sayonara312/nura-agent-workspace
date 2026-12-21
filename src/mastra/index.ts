import { Mastra } from "@mastra/core";
import {
  criticAgent,
  orchestratorAgent,
  researcherAgent,
  synthesizerAgent,
} from "./agents";
import { deepResearchWorkflow } from "./workflows/deep-research";

export const mastra = new Mastra({
  agents: {
    orchestratorAgent,
    researcherAgent,
    criticAgent,
    synthesizerAgent,
  },
  workflows: {
    deepResearchWorkflow,
  },
});
