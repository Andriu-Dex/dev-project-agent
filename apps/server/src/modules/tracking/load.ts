import type {TrelloItem,TrelloSnapshot} from '@dev-project-agent/contracts';

export function isOpenActivity(item:TrelloItem) {
  return !item.archived&&item.kind==='activity'&&item.state!=='completed';
}

export function memberOpenLoad(snapshot:TrelloSnapshot,memberId:string) {
  return snapshot.items.filter(item=>isOpenActivity(item)&&item.memberIds.includes(memberId)).length;
}
