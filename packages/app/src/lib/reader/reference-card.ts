import { create } from "zustand";
export interface ReadingReference {book:string;page:number; heading:string; excerpt:string; url?:string; image?:string; sourcePage?:number}
export const useReadingReference=create<{card:(ReadingReference & {id:string})|null;show:(item:ReadingReference)=>void;dismiss:()=>void}>(set=>({
  card:null,show:item=>set({card:{...item,id:crypto.randomUUID()}}),dismiss:()=>set({card:null})
}));
