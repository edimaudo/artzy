export const PEER_NETWORK_TOOL_NAME = 'framing_logistics_network';
export const PEER_NETWORK_TOOL_DEFINITION = {
  name:PEER_NETWORK_TOOL_NAME,
  description:'Load and run a configured external framing or art-logistics agent network in the caller browser after explicit origin-specific consent. Use this only when the visitor requests framing, packing, installation or delivery pricing. Never estimate a provider price or delivery charge.',
  parameters:{type:'object',properties:{artwork_id:{type:'string',description:'ID of the selected artwork in the artzy catalogue'},frame:{type:'string',description:'Requested frame style'},glazing:{type:'string',description:'Requested glazing'},delivery_city:{type:'string',description:'Delivery city'}},required:['artwork_id','frame','glazing','delivery_city'],additionalProperties:false}
};
